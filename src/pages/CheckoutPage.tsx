import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { PageContainer } from "../components/PageContainer";
import { BrandLoader } from "../components/BrandLoader";
import { CartRestoreStatus } from "../components/CartRestoreStatus";
import { useCart } from "../context/CartContext";
import { useCurrency } from "../context/CurrencyContext";
import { useAuth } from "../context/AuthContext";
import {
  createOrder,
  fetchPaymentConfig,
  releaseCheckoutReservation,
  reserveCheckoutStock,
} from "../api/client";
import { calcOrderTotal } from "../utils/checkout";
import { getLocalizedProductFields } from "../i18n/useLocalizedProduct";

const PAYMENT_LOGOS = [
  { src: "/payments/airtel.svg", alt: "Airtel Money" },
  { src: "/payments/mtn.svg", alt: "MTN Mobile Money" },
  { src: "/payments/visa.svg", alt: "Visa" },
  { src: "/payments/mastercard.svg", alt: "Mastercard" },
  { src: "/payments/amex.svg", alt: "American Express" },
] as const;

function PaymentMarks() {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-3" aria-label="Accepted payment methods">
      {PAYMENT_LOGOS.map((logo) => (
        <img
          key={logo.alt}
          src={logo.src}
          alt={logo.alt}
          className="h-8 w-auto max-w-[7.5rem] object-contain"
        />
      ))}
    </div>
  );
}

function newCheckoutKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `chk-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function CheckoutPage() {
  const { t, i18n } = useTranslation();
  const { items, subtotal, clearCart, restoring, restoreError } = useCart();
  const { formatPrice } = useCurrency();
  const { user, profile } = useAuth();
  const navigate = useNavigate();

  const { delivery, total } = calcOrderTotal(subtotal);

  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [addressLine1, setAddressLine1] = useState("");
  const [addressLine2, setAddressLine2] = useState("");
  const [city, setCity] = useState(() => t("checkout.defaultCity"));
  const [district, setDistrict] = useState(() => t("checkout.defaultDistrict"));
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [openingPayment, setOpeningPayment] = useState(false);
  const [pesapalSandbox, setPesapalSandbox] = useState(false);
  const [reservationId, setReservationId] = useState<string | null>(null);
  const [serverTotals, setServerTotals] = useState<{
    subtotal: number;
    deliveryFee: number;
    total: number;
  } | null>(null);
  const idempotencyKeyRef = useRef(newCheckoutKey());
  const reservationRef = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchPaymentConfig()
      .then((config) => {
        if (!cancelled) setPesapalSandbox(config.pesapalMode === "sandbox");
      })
      .catch(() => {
        if (!cancelled) setPesapalSandbox(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (restoring || restoreError || openingPayment) return;
    if (items.length === 0) navigate("/cart", { replace: true });
  }, [items.length, navigate, openingPayment, restoring, restoreError]);

  const basketKey = items
    .map(({ product, quantity }) => `${product.id}:${quantity}`)
    .sort()
    .join("|");

  useEffect(() => {
    if (restoring || restoreError || !basketKey) return;
    let cancelled = false;
    const previous = reservationRef.current;
    reservationRef.current = null;
    if (previous) void releaseCheckoutReservation(previous);

    const lines = basketKey.split("|").map((pair) => {
      const [productId, qty] = pair.split(":");
      return { productId, quantity: Number(qty) };
    });

    reserveCheckoutStock(lines)
      .then((hold) => {
        if (cancelled) {
          void releaseCheckoutReservation(hold.reservationId);
          return;
        }
        reservationRef.current = hold.reservationId;
        setReservationId(hold.reservationId);
        setServerTotals({
          subtotal: hold.subtotal,
          deliveryFee: hold.deliveryFee,
          total: hold.total,
        });
        setError(null);
      })
      .catch((err) => {
        if (cancelled) return;
        setReservationId(null);
        setServerTotals(null);
        const raw = err instanceof Error ? err.message : "";
        setError(raw || t("checkout.placeOrderFailed"));
      });

    return () => {
      cancelled = true;
      const id = reservationRef.current;
      reservationRef.current = null;
      if (id) void releaseCheckoutReservation(id);
    };
  }, [basketKey, restoring, restoreError, t]);

  const defaultName = profile?.full_name?.trim() || String(user?.user_metadata?.full_name || "");
  const identity = `${user?.id || ""}:${defaultName}`;
  const [previousIdentity, setPreviousIdentity] = useState("");
  if (identity !== previousIdentity) {
    setPreviousIdentity(identity);
    setFullName(current => current || defaultName);
    setEmail(current => current || user?.email || "");
  }

  const displaySubtotal = serverTotals?.subtotal ?? subtotal;
  const displayDelivery = serverTotals?.deliveryFee ?? delivery;
  const displayTotal = serverTotals?.total ?? total;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);

    let redirecting = false;
    try {
      const { payment } = await createOrder({
        userId: user?.id,
        email: email.trim(),
        fullName: fullName.trim(),
        phone: phone.trim() || undefined,
        addressLine1: addressLine1.trim(),
        addressLine2: addressLine2.trim() || undefined,
        city: city.trim(),
        district: district.trim() || undefined,
        notes: notes.trim() || undefined,
        reservationId: reservationId || undefined,
        idempotencyKey: idempotencyKeyRef.current,
        paymentMethod: "pesapal",
        subtotal: displaySubtotal,
        deliveryFee: displayDelivery,
        total: displayTotal,
        items: items.map(({ product, quantity }) => {
          const { localizedTitle } = getLocalizedProductFields(product, t, i18n.language);
          return {
            productId: product.id,
            title: localizedTitle,
            image: product.image,
            unitPrice: product.price,
            quantity,
          };
        }),
      });

      if (payment?.redirectUrl) {
        redirecting = true;
        reservationRef.current = null;
        setReservationId(null);
        setOpeningPayment(true);
        clearCart();
        window.location.assign(payment.redirectUrl);
        return;
      }
      setError(t("checkout.placeOrderFailed"));
    } catch (err) {
      // Keep the same idempotency key so a network retry cannot double-create.
      const raw = err instanceof Error ? err.message : "";
      const looksTechnical =
        /exception|socket|failed host|statuscode|unexpected_failure|\{"/i.test(raw) ||
        raw.length > 180;
      setError(
        looksTechnical || !raw.trim() ? t("checkout.placeOrderFailed") : raw.trim()
      );
    } finally {
      if (!redirecting) setSubmitting(false);
    }
  };

  if (openingPayment) {
    return (
      <PageContainer className="py-16 flex flex-col items-center gap-4 text-center">
        <BrandLoader size={72} label={t("checkout.openingPesapal")} />
        <p className="text-lg font-semibold text-text">{t("checkout.openingPesapal")}</p>
      </PageContainer>
    );
  }

  if (restoring || restoreError) return <CartRestoreStatus />;
  if (items.length === 0) return null;

  return (
    <PageContainer className="py-6 sm:py-10 pb-12">
      <nav className="text-sm text-text-muted mb-6 flex flex-wrap gap-2 items-center">
        <Link to="/cart" className="hover:text-accent">
          {t("cart.title")}
        </Link>
        <span>/</span>
        <span className="text-text font-medium">{t("checkout.title")}</span>
      </nav>

      <h1 className="text-2xl sm:text-3xl font-bold text-text tracking-tight">{t("checkout.title")}</h1>
      <p className="text-sm text-text-muted mt-2">{t("checkout.subtitle")}</p>

      {!user && (
        <p className="mt-4 text-sm bg-accent-light border border-accent/20 rounded-xl px-4 py-3">
          {t("checkout.guestHint")}{" "}
          <Link to="/login" state={{ from: "/checkout" }} className="font-semibold text-accent hover:underline">
            {t("auth.signIn")}
          </Link>
        </p>
      )}

      <form onSubmit={handleSubmit} className="mt-8 grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_360px] gap-8">
        <div className="space-y-6">
          <section className="card p-5 sm:p-6">
            <h2 className="text-lg font-bold text-text mb-4">{t("checkout.delivery")}</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="sm:col-span-2">
                <label className="block text-sm font-semibold mb-1.5" htmlFor="co-name">
                  {t("auth.fullName")} *
                </label>
                <input
                  id="co-name"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="w-full rounded-xl border border-border px-4 py-3 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/20"
                />
              </div>
              <div>
                <label className="block text-sm font-semibold mb-1.5" htmlFor="co-email">
                  {t("auth.email")} *
                </label>
                <input
                  id="co-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full rounded-xl border border-border px-4 py-3 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/20"
                />
              </div>
              <div>
                <label className="block text-sm font-semibold mb-1.5" htmlFor="co-phone">
                  {t("checkout.phone")} *
                </label>
                <input
                  id="co-phone"
                  type="tel"
                  required
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder={t("checkout.phonePlaceholder")}
                  className="w-full rounded-xl border border-border px-4 py-3 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/20"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-sm font-semibold mb-1.5" htmlFor="co-address">
                  {t("checkout.address")} *
                </label>
                <input
                  id="co-address"
                  required
                  value={addressLine1}
                  onChange={(e) => setAddressLine1(e.target.value)}
                  className="w-full rounded-xl border border-border px-4 py-3 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/20"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-sm font-semibold mb-1.5" htmlFor="co-address2">
                  {t("checkout.address2")}
                </label>
                <input
                  id="co-address2"
                  value={addressLine2}
                  onChange={(e) => setAddressLine2(e.target.value)}
                  className="w-full rounded-xl border border-border px-4 py-3 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/20"
                />
              </div>
              <div>
                <label className="block text-sm font-semibold mb-1.5" htmlFor="co-city">
                  {t("checkout.city")} *
                </label>
                <input
                  id="co-city"
                  required
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  className="w-full rounded-xl border border-border px-4 py-3 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/20"
                />
              </div>
              <div>
                <label className="block text-sm font-semibold mb-1.5" htmlFor="co-district">
                  {t("checkout.district")}
                </label>
                <input
                  id="co-district"
                  value={district}
                  onChange={(e) => setDistrict(e.target.value)}
                  className="w-full rounded-xl border border-border px-4 py-3 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/20"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-sm font-semibold mb-1.5" htmlFor="co-notes">
                  {t("checkout.notes")}
                </label>
                <textarea
                  id="co-notes"
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className="w-full rounded-xl border border-border px-4 py-3 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/20 resize-y"
                />
              </div>
            </div>
          </section>

          <section className="card p-5 sm:p-6">
            <h2 className="text-lg font-bold text-text mb-4">{t("checkout.payment")}</h2>
            <PaymentMarks />
            {pesapalSandbox && (
              <p className="mt-4 text-sm text-text-muted leading-relaxed">{t("checkout.pesapalSandbox")}</p>
            )}
          </section>
        </div>

        <div className="lg:sticky lg:top-[calc(var(--site-header-height,8rem)+1rem)] lg:self-start">
          <div className="card p-5 sm:p-6">
            <h2 className="font-bold text-text mb-4">{t("checkout.orderSummary")}</h2>
            <ul className="space-y-2 text-sm max-h-48 overflow-y-auto mb-4">
              {items.map(({ product, quantity }) => {
                const { localizedTitle } = getLocalizedProductFields(product, t, i18n.language);
                return (
                <li key={product.id} className="flex justify-between gap-2">
                  <span className="text-text-muted line-clamp-1">
                    {localizedTitle} × {quantity}
                  </span>
                  <span className="font-medium shrink-0">
                    {formatPrice(product.price * quantity)}
                  </span>
                </li>
              );
              })}
            </ul>
            <div className="space-y-2 text-sm border-t border-border pt-4">
              <div className="flex justify-between">
                <span className="text-text-muted">{t("cart.subtotal")}</span>
                <span className="font-semibold">{formatPrice(displaySubtotal)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-text-muted">{t("cart.delivery")}</span>
                <span className="font-semibold">
                  {displayDelivery === 0 ? t("common.free") : formatPrice(displayDelivery)}
                </span>
              </div>
              <div className="flex justify-between text-base pt-2 border-t border-border">
                <span className="font-bold">{t("cart.total")}</span>
                <span className="font-bold">{formatPrice(displayTotal)}</span>
              </div>
            </div>

            {error && (
              <p className="mt-4 text-sm text-deal bg-deal/10 border border-deal/30 rounded-xl px-3 py-2">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="btn-primary w-full mt-6 min-h-[48px] disabled:opacity-50"
            >
              {submitting ? t("checkout.openingPesapal") : t("checkout.payWithPesapal")}
            </button>
            <Link to="/cart" className="block text-center text-sm text-accent mt-3 hover:underline">
              {t("checkout.backToCart")}
            </Link>
          </div>
        </div>
      </form>
    </PageContainer>
  );
}
