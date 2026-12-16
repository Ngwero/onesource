import i18n from "../i18n";
import { getSupabase, isSupabaseConfigured } from "../lib/supabase";
import type { Product } from "../types/product";
import type { Category } from "../types/product";
import type { HeroSlide } from "../types/hero";
import type { KitchenCollage } from "../types/kitchenCollage";
import type { CreateOrderPayload, CreatedOrder, Order } from "../types/order";
import { isExportCatalogueProduct } from "../utils/exportOrder";

const API_BASE = import.meta.env.VITE_API_URL || "/api";

const guestOrderTokens = new Map<string, string>();
async function orderHeaders(id?: string): Promise<Record<string, string>> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (isSupabaseConfigured) {
    const { data: { session } } = await getSupabase().auth.getSession();
    if (session) headers.Authorization = `Bearer ${session.access_token}`;
  }
  if (id) {
    let token = guestOrderTokens.get(id);
    try { token ??= sessionStorage.getItem(`order-access:${id}`) ?? undefined; } catch { /* storage unavailable */ }
    if (token) headers["X-Order-Token"] = token;
  }
  return headers;
}

function isKitchenSku(p: Product): boolean {
  return p.id.startsWith("kitchen-") || p.category === "kitchen-ware";
}

function isCosmeticsSku(p: Product): boolean {
  return p.id.startsWith("cosmetics-") || p.category === "cosmetics";
}

function isPharmacySku(p: Product): boolean {
  return p.id.startsWith("pharmacy-") || p.category === "pharmacy";
}

function isFreshSku(p: Product): boolean {
  return !isKitchenSku(p) && !isCosmeticsSku(p) && !isPharmacySku(p);
}

/**
 * A cold API (Railway just woke, or Supabase cancelled the first statement) can
 * fail or sit much longer than the next call. Stay above that, then try once more.
 * A real outage still fails the second attempt.
 */
const CATALOG_ATTEMPT_MS = 45_000;
const CATALOG_RETRY_PAUSE_MS = 800;

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

async function fetchProductsPageRaw(
  search: URLSearchParams,
  page: number,
  signal?: AbortSignal
): Promise<{ products: Product[]; total: number }> {
  const query = new URLSearchParams(search);
  query.set("page", String(page));
  const res = await fetch(`${API_BASE}/products?${query.toString()}`, { signal });
  if (!res.ok) throw new Error(i18n.t("errors.loadProductsApi"));
  const data = await res.json();
  return {
    products: (data.products as Product[]) ?? [],
    total: typeof data.total === "number" ? data.total : 0,
  };
}

/** When API ignores shop=fresh, binary-search the first page that has produce. */
async function findLegacyFreshStartPage(
  search: URLSearchParams,
  pageSize: number,
  catalogTotal: number,
  signal?: AbortSignal
): Promise<number> {
  const last = catalogTotal <= 0 ? 0 : Math.floor((catalogTotal - 1) / pageSize);
  let lo = 0;
  let hi = last;
  let answer = last;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const { products } = await fetchProductsPageRaw(search, mid, signal);
    if (products.some(isFreshSku)) {
      answer = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  return answer;
}

async function fetchProductsAttempt(
  params: {
    category?: string;
    q?: string;
    shop?: "fresh" | "kitchen" | "cosmetics" | "pharmacy";
  } | undefined,
  signal: AbortSignal
): Promise<Product[]> {
  const shop = params?.shop ?? "fresh";
  const search = new URLSearchParams();
  if (params?.category) search.set("category", params.category);
  if (params?.q) search.set("q", params.q);
  search.set("shop", shop);
  const pageSize = 1000;
  search.set("pageSize", String(pageSize));

  const first = await fetchProductsPageRaw(search, 0, signal);
  let startPage = 0;

  if (shop === "fresh" && !params?.category && !params?.q) {
    const produceOnFirst = first.products.filter(isFreshSku);
    if (first.products.length > 0 && produceOnFirst.length === 0) {
      startPage = await findLegacyFreshStartPage(search, pageSize, first.total, signal);
    }
  }

  const matchesShop =
    shop === "kitchen"
      ? isKitchenSku
      : shop === "cosmetics"
        ? isCosmeticsSku
        : shop === "pharmacy"
          ? isPharmacySku
          : isFreshSku;
  const serverFiltered =
    startPage === 0 && first.total > 0 && first.products.every(matchesShop);
  if (serverFiltered) {
    const pageCount = Math.min(Math.ceil(first.total / pageSize), 50);
    const pages: Product[][] = [first.products];
    const concurrency = 4;
    for (let from = 1; from < pageCount; from += concurrency) {
      const batch = await Promise.all(
        Array.from({ length: Math.min(concurrency, pageCount - from) }, (_, i) =>
          fetchProductsPageRaw(search, from + i, signal).then((r) => r.products.filter(matchesShop))
        )
      );
      pages.push(...batch);
    }
    return pages.flat();
  }

  const products: Product[] = [];
  let page = startPage;
  let total = first.total || Infinity;
  const maxPages = 50;

  while (products.length < total && page - startPage < maxPages) {
    const batch =
      page === 0 && startPage === 0
        ? first.products
        : (await fetchProductsPageRaw(search, page, signal)).products;

    if (shop === "fresh") {
      const fresh = batch.filter(isFreshSku);
      products.push(...fresh);
      // Old API: once we leave the kitchen block, empty fresh page means done.
      if (startPage > 0 && fresh.length === 0) break;
    } else if (shop === "kitchen") {
      const kitchen = batch.filter(isKitchenSku);
      products.push(...kitchen);
      if (kitchen.length === 0) break;
    } else if (shop === "cosmetics") {
      const cosmetics = batch.filter(isCosmeticsSku);
      products.push(...cosmetics);
      if (cosmetics.length === 0) break;
    } else if (shop === "pharmacy") {
      const pharmacy = batch.filter(isPharmacySku);
      products.push(...pharmacy);
      if (pharmacy.length === 0) break;
    } else {
      products.push(...batch);
    }

    if (batch.length === 0) break;
    page += 1;
    if (startPage > 0) {
      total = Math.max(0, first.total - startPage * pageSize);
    }
  }

  return products;
}

function attemptWithTimeout<T>(
  attempt: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number
): Promise<T> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  return attempt(controller.signal).finally(() => window.clearTimeout(timer));
}

async function withOneRetry<T>(
  attempt: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number
): Promise<T> {
  try {
    return await attemptWithTimeout(attempt, timeoutMs);
  } catch {
    await new Promise((resolve) => window.setTimeout(resolve, CATALOG_RETRY_PAUSE_MS));
    try {
      return await attemptWithTimeout(attempt, timeoutMs);
    } catch (error) {
      if (isAbortError(error)) {
        throw new Error(i18n.t("errors.loadProductsApi"), { cause: error });
      }
      throw error;
    }
  }
}

/** A shop's whole catalogue (full product fields). Slow on a cold API; never await it for first paint. */
export function fetchProducts(params?: {
  category?: string;
  q?: string;
  shop?: "fresh" | "kitchen" | "cosmetics" | "pharmacy";
}): Promise<Product[]> {
  return withOneRetry((signal) => fetchProductsAttempt(params, signal), CATALOG_ATTEMPT_MS);
}

/**
 * First screen of a shop: one small card-only page. Retried once only if that
 * request fails. 45s is the abort ceiling, not how long a healthy call waits.
 */
export function fetchFirstProductsBatch(
  shop: "fresh" | "kitchen" | "cosmetics",
  pageSize: number
): Promise<ProductListPage> {
  return withOneRetry(
    (signal) => fetchProductListPage({ shop }, 0, pageSize, signal),
    CATALOG_ATTEMPT_MS
  );
}

/**
 * Rest of a small shop (Fresh) as cards, after the first screen is up.
 * Skips description and details JSON — the full-row catalogue is ~400KB and
 * the query that builds it is what stalls a cold database. Not for Kitchen
 * or Cosmetics (tens of thousands of rows).
 */
export function fetchCardCatalog(
  shop: "fresh" | "kitchen" | "cosmetics"
): Promise<ProductListPage> {
  return withOneRetry(
    (signal) => fetchProductListPage({ shop }, 0, 1000, signal),
    CATALOG_ATTEMPT_MS
  );
}

/** One page of a single Kitchen Ware aisle (newest first) — for home-page shelves. */
export async function fetchKitchenAislePage(
  aisleId: string,
  pageSize = 24
): Promise<{ products: Product[]; total: number }> {
  const search = new URLSearchParams({
    shop: "kitchen",
    aisle: aisleId,
    pageSize: String(pageSize),
    // Shelves render cards. Full rows include descriptions and details JSON.
    fields: "card",
  });
  return fetchProductsPageRaw(search, 0);
}

export type ProductSort = "aisles" | "newest" | "top" | "price-asc" | "price-desc" | "name";

/** Server-side filters for a paged product listing (GET /api/products). */
export type ProductListQuery = {
  shop?: "fresh" | "kitchen" | "cosmetics" | "pharmacy";
  aisle?: string;
  category?: string;
  q?: string;
  sale?: boolean;
  prime?: boolean;
  sort?: ProductSort;
  /** Title must start with one of these words (e.g. a brand's name variants). */
  titlePrefix?: string[];
};

export type ProductListPage = { products: Product[]; total: number; hasMore: boolean };

function listQueryParams(query: ProductListQuery): URLSearchParams {
  const search = new URLSearchParams();
  if (query.shop) search.set("shop", query.shop);
  if (query.aisle) search.set("aisle", query.aisle);
  if (query.category) search.set("category", query.category);
  if (query.q) search.set("q", query.q);
  if (query.sale) search.set("sale", "1");
  if (query.prime) search.set("prime", "1");
  if (query.sort) search.set("sort", query.sort);
  for (const prefix of query.titlePrefix ?? []) search.append("titlePrefix", prefix);
  return search;
}

export async function fetchProductListPage(
  query: ProductListQuery,
  page: number,
  pageSize: number,
  signal?: AbortSignal
): Promise<ProductListPage> {
  const search = listQueryParams(query);
  search.set("page", String(page));
  search.set("pageSize", String(pageSize));
  // Listings only render cards: skip descriptions and the full details JSON.
  search.set("fields", "card");
  const res = await fetch(`${API_BASE}/products?${search.toString()}`, { signal });
  if (!res.ok) throw new Error(i18n.t("errors.loadProductsApi"));
  const data = await res.json();
  const raw = (data.products as Product[]) ?? [];
  // Default Fresh pages must not lead with export sodas if an older API still mixes them in.
  const products =
    query.shop === "fresh" && !query.category && !query.q
      ? raw.filter((product) => !isExportCatalogueProduct(product))
      : raw;
  const total = typeof data.total === "number" ? data.total : 0;
  const hasMore =
    typeof data.hasMore === "boolean" ? data.hasMore : (page + 1) * pageSize < total;
  return { products, total, hasMore };
}

/** Titles of every product matching `query` — lightweight input for facets like brands. */
export async function fetchProductTitles(
  query: ProductListQuery,
  signal?: AbortSignal
): Promise<string[]> {
  const res = await fetch(`${API_BASE}/products/titles?${listQueryParams(query).toString()}`, {
    signal,
  });
  if (!res.ok) throw new Error(i18n.t("errors.loadProductsApi"));
  const data = await res.json();
  return (data.titles as string[]) ?? [];
}

export async function fetchProductById(id: string): Promise<Product | undefined> {
  const res = await fetch(`${API_BASE}/products/${id}`);
  if (res.status === 404) return undefined;
  if (!res.ok) throw new Error(i18n.t("errors.loadProduct"));
  const data = await res.json();
  return data.product as Product;
}

export async function fetchCategories(): Promise<Category[]> {
  let res = await fetch(`${API_BASE}/categories`);
  if (!res.ok) {
    res = await fetch(`${API_BASE}/products/categories`);
  }
  if (!res.ok) throw new Error(i18n.t("errors.loadCategories"));
  const data = await res.json();
  return data.categories as Category[];
}

export async function updateCategoryImage(
  categoryId: string,
  image: string
): Promise<Category> {
  const res = await fetch(`${API_BASE}/categories/${categoryId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ image }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || i18n.t("errors.updateCategoryImage"));
  return data.category as Category;
}

const heroSlideCache = new Map<string, Promise<HeroSlide[]>>();

export async function fetchHeroSlides(
  placement: "home" | "exports" | "kitchen" | "cosmetics" | "onboarding" = "home"
): Promise<HeroSlide[]> {
  const cached = heroSlideCache.get(placement);
  if (cached) return cached;
  const pending = (async () => {
    const res = await fetch(`${API_BASE}/hero/slides?placement=${placement}`);
    if (!res.ok) throw new Error(i18n.t("errors.loadHeroSlides"));
    const data = await res.json();
    return (data.slides as HeroSlide[]) ?? [];
  })().catch((error) => {
    heroSlideCache.delete(placement);
    throw error;
  });
  heroSlideCache.set(placement, pending);
  return pending;
}

export async function fetchKitchenCollage(): Promise<KitchenCollage> {
  const res = await fetch(`${API_BASE}/kitchen/collage`);
  if (!res.ok) throw new Error(i18n.t("errors.loadKitchenCollage"));
  const data = await res.json();
  return data.collage as KitchenCollage;
}

function newIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `ord-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export type CheckoutReservation = {
  reservationId: string;
  expiresAt: string;
  expiresInMs: number;
  subtotal: number;
  deliveryFee: number;
  total: number;
  currency: string;
};

/** Hold catalogue stock for ~10 minutes while the guest finishes checkout. */
export async function reserveCheckoutStock(
  items: { productId: string; quantity: number }[]
): Promise<CheckoutReservation> {
  const res = await fetch(`${API_BASE}/orders/reserve`, {
    method: "POST",
    headers: await orderHeaders(),
    body: JSON.stringify({ items }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || i18n.t("errors.placeOrderFailed"));
  return data as CheckoutReservation;
}

export async function releaseCheckoutReservation(reservationId: string): Promise<void> {
  if (!reservationId) return;
  await fetch(`${API_BASE}/orders/reserve/${encodeURIComponent(reservationId)}`, {
    method: "DELETE",
    headers: await orderHeaders(),
  }).catch(() => undefined);
}

export async function fetchPaymentConfig(): Promise<{ pesapal: boolean; pesapalMode: string | null }> {
  const res = await fetch(`${API_BASE}/payments/config`);
  if (!res.ok) return { pesapal: false, pesapalMode: null };
  const data = await res.json().catch(() => ({}));
  return {
    pesapal: Boolean(data.pesapal),
    pesapalMode: typeof data.pesapalMode === "string" ? data.pesapalMode : null,
  };
}

export type MedConnectClinician = { id: string; name: string; licence: string };
export type MedConnectPharmacy = {
  id: string;
  name: string;
  address: string;
  licence: string;
  distanceKm: number;
};

export async function fetchCertifiedClinicians(): Promise<MedConnectClinician[]> {
  const res = await fetch(`${API_BASE}/medconnect/clinicians`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || i18n.t("pharmacy.medconnect.failed"));
  return (data.clinicians ?? []) as MedConnectClinician[];
}

export async function fetchNearbyPharmacies(latitude: number, longitude: number): Promise<MedConnectPharmacy[]> {
  const qs = new URLSearchParams({ lat: String(latitude), lng: String(longitude) });
  const res = await fetch(`${API_BASE}/medconnect/pharmacies/nearby?${qs}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || i18n.t("pharmacy.medconnect.failed"));
  return (data.pharmacies ?? []) as MedConnectPharmacy[];
}

export async function submitMedConnectRequest(body: {
  patientName: string;
  phone: string;
  addressLine: string;
  fulfilment: "delivery" | "pickup";
  clinicianId: string;
  pharmacyId: string;
  prescription: string;
  consent: boolean;
}): Promise<{ id: string; reference: string; status: string }> {
  const res = await fetch(`${API_BASE}/medconnect/requests`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || i18n.t("pharmacy.medconnect.failed"));
  return data as { id: string; reference: string; status: string };
}

export async function syncPesapalStatus(
  orderTrackingId: string,
  merchantReference?: string
): Promise<{ status: string; orderId: string | null }> {
  const qs = new URLSearchParams({ orderTrackingId });
  if (merchantReference) qs.set("orderMerchantReference", merchantReference);
  const res = await fetch(`${API_BASE}/payments/pesapal/status?${qs}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || i18n.t("checkout.pesapalStatusFailed"));
  return { status: String(data.status || "pending"), orderId: data.orderId ?? null };
}

export async function createOrder(payload: CreateOrderPayload): Promise<CreatedOrder> {
  const idempotencyKey = payload.idempotencyKey || newIdempotencyKey();
  const headers = await orderHeaders();
  headers["Idempotency-Key"] = idempotencyKey;
  const res = await fetch(`${API_BASE}/orders`, {
    method: "POST",
    headers,
    body: JSON.stringify({ ...payload, idempotencyKey }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || i18n.t("errors.placeOrderFailed"));
  if (typeof data.accessToken === "string") {
    guestOrderTokens.set(data.order.id, data.accessToken);
    try { sessionStorage.setItem(`order-access:${data.order.id}`, data.accessToken); } catch { /* memory fallback */ }
  }
  return {
    order: data.order as Order,
    payment: data.payment?.redirectUrl ? data.payment : undefined,
  };
}

export async function fetchOrders(userId: string): Promise<Order[]> {
  const res = await fetch(`${API_BASE}/orders?userId=${encodeURIComponent(userId)}`, { headers: await orderHeaders() });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || i18n.t("errors.loadOrders"));
  return (data.orders as Order[]) ?? [];
}

export async function fetchOrderById(id: string, userId?: string): Promise<Order | undefined> {
  const qs = userId ? `?userId=${encodeURIComponent(userId)}` : "";
  const res = await fetch(`${API_BASE}/orders/${id}${qs}`, { headers: await orderHeaders(id) });
  if (res.status === 404) return undefined;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || i18n.t("errors.loadOrder"));
  return data.order as Order;
}

export async function requestPasswordReset(
  email: string,
  redirectTo: string
): Promise<{ error: string | null; sent?: boolean }> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 45_000);

  try {
    const res = await fetch(`${API_BASE}/auth/forgot-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, redirectTo }),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 404) {
      return { error: (data.error as string) || i18n.t("errors.emailNotRegistered") };
    }
    if (!res.ok) {
      return { error: (data.error as string) || i18n.t("errors.passwordResetFailed") };
    }
    return { error: null, sent: Boolean(data.sent) };
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") {
      return { error: i18n.t("errors.passwordResetTimeout") };
    }
    return {
      error: e instanceof Error ? e.message : i18n.t("errors.passwordResetFailed"),
    };
  } finally {
    window.clearTimeout(timeout);
  }
}

export type LoginVerifyResult = {
  error: string | null;
  verified?: boolean;
  accessToken?: string;
  refreshToken?: string;
};

export async function requestLoginOtp(
  email: string,
  password: string
): Promise<LoginVerifyResult> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 45_000);

  try {
    const res = await fetch(`${API_BASE}/auth/login/request-otp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { error: (data.error as string) || i18n.t("errors.signInFailed") };
    }
    return { error: null, verified: Boolean(data.verified) };
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") {
      return { error: i18n.t("errors.signInTimeout") };
    }
    return {
      error: e instanceof Error ? e.message : i18n.t("errors.signInFailed"),
    };
  } finally {
    window.clearTimeout(timeout);
  }
}

export async function verifyLoginOtp(
  email: string,
  otp: string
): Promise<LoginVerifyResult> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 30_000);

  try {
    const res = await fetch(`${API_BASE}/auth/login/verify-otp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, otp }),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { error: (data.error as string) || i18n.t("errors.otpInvalid") };
    }
    return {
      error: null,
      accessToken: data.accessToken as string,
      refreshToken: data.refreshToken as string,
    };
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") {
      return { error: i18n.t("errors.signInTimeout") };
    }
    return {
      error: e instanceof Error ? e.message : i18n.t("errors.otpInvalid"),
    };
  } finally {
    window.clearTimeout(timeout);
  }
}

export async function sendWelcomeEmail(accessToken: string): Promise<void> {
  await fetch(`${API_BASE}/auth/welcome`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });
}

export type SignUpResult = {
  error: string | null;
  accessToken?: string;
  refreshToken?: string;
  needsSignIn?: boolean;
};

/** Create account via API (Admin + Brevo) — same mail path as login OTP. */
export async function signUpAccount(
  email: string,
  password: string,
  fullName: string
): Promise<SignUpResult> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 45_000);

  try {
    const res = await fetch(`${API_BASE}/auth/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: email.trim().toLowerCase(),
        password,
        fullName: fullName.trim(),
      }),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { error: (data.error as string) || i18n.t("errors.signUpFailed") };
    }
    return {
      error: null,
      accessToken: data.accessToken as string | undefined,
      refreshToken: data.refreshToken as string | undefined,
      needsSignIn: Boolean(data.needsSignIn),
    };
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") {
      return { error: i18n.t("errors.signUpFailed") };
    }
    return {
      error: e instanceof Error ? e.message : i18n.t("errors.signUpFailed"),
    };
  } finally {
    window.clearTimeout(timeout);
  }
}

export async function checkApiHealth(): Promise<boolean> {
  try {
    const res = await fetch(`${API_BASE}/health`);
    return res.ok;
  } catch {
    return false;
  }
}

export type ProductReview = {
  id: string;
  rating: number;
  title?: string | null;
  body: string;
  verified_purchase?: boolean;
  created_at?: string;
};

export type ReviewEligibility = {
  eligible: boolean;
  reason: string | null;
  orderId: string | null;
};

export type ProductQuestion = {
  id: string;
  question: string;
  answer?: string | null;
  answered_at?: string | null;
  created_at?: string;
};

async function authHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (isSupabaseConfigured) {
    const {
      data: { session },
    } = await getSupabase().auth.getSession();
    if (session) headers.Authorization = `Bearer ${session.access_token}`;
  }
  return headers;
}

export async function fetchProductReviews(productId: string): Promise<ProductReview[]> {
  const res = await fetch(`${API_BASE}/products/${encodeURIComponent(productId)}/reviews`);
  if (!res.ok) return [];
  const data = await res.json().catch(() => ({}));
  return Array.isArray(data.reviews) ? data.reviews : [];
}

export async function fetchReviewEligibility(productId: string): Promise<ReviewEligibility> {
  const res = await fetch(
    `${API_BASE}/products/${encodeURIComponent(productId)}/reviews/eligibility`,
    { headers: await authHeaders() }
  );
  if (res.status === 401) {
    return { eligible: false, reason: "sign_in", orderId: null };
  }
  if (!res.ok) {
    return { eligible: false, reason: "unavailable", orderId: null };
  }
  const data = await res.json();
  return {
    eligible: Boolean(data.eligible),
    reason: data.reason ?? null,
    orderId: data.orderId ?? data.order_id ?? null,
  };
}

export async function submitProductReview(
  productId: string,
  payload: { orderId: string; rating: number; title?: string; body: string }
): Promise<ProductReview> {
  const res = await fetch(`${API_BASE}/products/${encodeURIComponent(productId)}/reviews`, {
    method: "POST",
    headers: await authHeaders(),
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data.error as string) || i18n.t("reviews.submitFailed"));
  return data.review as ProductReview;
}

export async function fetchAlsoBoughtProducts(productId: string): Promise<Product[]> {
  const res = await fetch(`${API_BASE}/products/${encodeURIComponent(productId)}/also-bought`);
  if (!res.ok) return [];
  const data = await res.json().catch(() => ({}));
  return Array.isArray(data.products) ? data.products : [];
}

export async function fetchBuyAgainProducts(): Promise<Product[]> {
  const res = await fetch(`${API_BASE}/products/buy-again`, { headers: await authHeaders() });
  if (!res.ok) return [];
  const data = await res.json().catch(() => ({}));
  return Array.isArray(data.products) ? data.products : [];
}

export async function fetchProductQuestions(productId: string): Promise<ProductQuestion[]> {
  const res = await fetch(`${API_BASE}/products/${encodeURIComponent(productId)}/questions`);
  if (!res.ok) return [];
  const data = await res.json().catch(() => ({}));
  return Array.isArray(data.questions) ? data.questions : [];
}

export async function askProductQuestion(
  productId: string,
  question: string
): Promise<ProductQuestion> {
  const res = await fetch(`${API_BASE}/products/${encodeURIComponent(productId)}/questions`, {
    method: "POST",
    headers: await authHeaders(),
    body: JSON.stringify({ question }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data.error as string) || i18n.t("productQa.submitFailed"));
  return data.question as ProductQuestion;
}

export type ActiveDeal = {
  id: string;
  productId: string;
  title: string;
  dealPrice: number | null;
  startsAt: string;
  endsAt: string;
  dealOfDay: boolean;
  memberOnly: boolean;
  live: boolean;
  serverNow: string;
  msRemaining: number;
};

export async function fetchActiveDeals(): Promise<{ deals: ActiveDeal[]; serverNow: string }> {
  const res = await fetch(`${API_BASE}/deals/active`, { cache: "no-store" });
  if (!res.ok) return { deals: [], serverNow: new Date().toISOString() };
  const data = await res.json().catch(() => ({}));
  return {
    deals: Array.isArray(data.deals) ? data.deals : [],
    serverNow: data.serverNow || new Date().toISOString(),
  };
}

export async function fetchCartUpsell(productIds: string[]): Promise<Product[]> {
  if (!productIds.length) return [];
  const qs = new URLSearchParams({ productIds: productIds.join(",") });
  const res = await fetch(`${API_BASE}/cart/suggestions?${qs}`);
  if (!res.ok) {
    const post = await fetch(`${API_BASE}/cart/upsell/suggestions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items: productIds.map((id) => ({ productId: id })) }),
    });
    if (!post.ok) return [];
    const data = await post.json().catch(() => ({}));
    return Array.isArray(data.products) ? data.products : [];
  }
  const data = await res.json().catch(() => ({}));
  return Array.isArray(data.products) ? data.products : [];
}

export async function syncWishlist(productIds: string[]): Promise<string[]> {
  const res = await fetch(`${API_BASE}/wishlists`, {
    method: "PUT",
    headers: await authHeaders(),
    body: JSON.stringify({ productIds }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return productIds;
  return Array.isArray(data.productIds) ? data.productIds : productIds;
}

export async function createWishlistShareLink(): Promise<string | null> {
  const res = await fetch(`${API_BASE}/wishlists/share`, {
    method: "POST",
    headers: await authHeaders(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return null;
  return data.sharePath || (data.shareToken ? `/lists/shared/${data.shareToken}` : null);
}

export async function fetchSharedWishlist(token: string): Promise<{ name?: string; products: Product[] }> {
  const res = await fetch(`${API_BASE}/wishlists/shared/${encodeURIComponent(token)}`);
  if (!res.ok) return { products: [] };
  const data = await res.json().catch(() => ({}));
  return { name: data.name, products: Array.isArray(data.products) ? data.products : [] };
}

export async function submitReturnRequest(form: FormData): Promise<{ ok: boolean; error?: string }> {
  const headers: Record<string, string> = {};
  if (isSupabaseConfigured) {
    const { data: { session } } = await getSupabase().auth.getSession();
    if (session) headers.Authorization = `Bearer ${session.access_token}`;
  }
  const res = await fetch(`${API_BASE}/returns`, { method: "POST", headers, body: form });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, error: (data.error as string) || "Return failed" };
  return { ok: true };
}

export async function fetchSupportFaq(): Promise<{ id: string; question: string; answer: string }[]> {
  const res = await fetch(`${API_BASE}/support/faq`);
  if (!res.ok) return [];
  const data = await res.json().catch(() => ({}));
  return Array.isArray(data.items) ? data.items : [];
}

export async function openSupportThread(orderId?: string): Promise<{ id: string } | null> {
  const res = await fetch(`${API_BASE}/support/threads`, {
    method: "POST",
    headers: await authHeaders(),
    body: JSON.stringify({ orderId }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return null;
  return data.thread ?? null;
}

export async function fetchSupportMessages(threadId: string): Promise<{ id: string; body: string; senderRole: string; createdAt: string }[]> {
  const res = await fetch(`${API_BASE}/support/threads/${encodeURIComponent(threadId)}/messages`, {
    headers: await authHeaders(),
  });
  if (!res.ok) return [];
  const data = await res.json().catch(() => ({}));
  return Array.isArray(data.messages) ? data.messages : [];
}

export async function postSupportMessage(threadId: string, body: string): Promise<boolean> {
  const res = await fetch(`${API_BASE}/support/threads/${encodeURIComponent(threadId)}/messages`, {
    method: "POST",
    headers: await authHeaders(),
    body: JSON.stringify({ body }),
  });
  return res.ok;
}

export async function reorderDeliveredOrder(orderId: string): Promise<{ product: Product; quantity: number }[]> {
  const res = await fetch(`${API_BASE}/subscriptions/reorder/${encodeURIComponent(orderId)}`, {
    method: "POST",
    headers: await authHeaders(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data.error as string) || "Reorder failed");
  return Array.isArray(data.items) ? data.items : [];
}

export async function enrollOneSourcePlus(): Promise<boolean> {
  const res = await fetch(`${API_BASE}/membership/enroll`, {
    method: "POST",
    headers: await authHeaders(),
  });
  return res.ok;
}

export async function fetchMembershipMe(): Promise<{ enrolled: boolean; freeDeliveryThresholdUgx: number }> {
  const res = await fetch(`${API_BASE}/membership/me`, { headers: await authHeaders() });
  const data = await res.json().catch(() => ({}));
  return {
    enrolled: Boolean(data.enrolled),
    freeDeliveryThresholdUgx: Number(data.freeDeliveryThresholdUgx) || 100_000,
  };
}

export async function createStapleSubscription(productId: string, intervalDays = 14): Promise<boolean> {
  const res = await fetch(`${API_BASE}/subscriptions`, {
    method: "POST",
    headers: await authHeaders(),
    body: JSON.stringify({ productId, intervalDays }),
  });
  return res.ok;
}
