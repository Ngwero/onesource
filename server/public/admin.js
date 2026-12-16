const API = "/api/products";
const CATEGORIES_API = "/api/categories";
const HERO_API = "/api/hero/slides";
const ORDERS_API = "/api/orders";
const SUPPLIERS_API = "/api/suppliers";
const PACKAGING_API = "/api/packaging";
const NOTIFICATIONS_API = "/api/notifications";
const HEALTH = "/api/health";
const ADMIN_STATS = "/api/admin/stats";
const ADMIN_PRODUCT_COUNT = "/api/admin/product-count";
let SHOP = "http://localhost:5173";

async function detectShopUrl() {
  const host = location.hostname || "localhost";
  if (host !== "localhost" && host !== "127.0.0.1") {
    SHOP = location.origin;
    document.querySelectorAll("[data-shop-link]").forEach((a) => {
      a.href = SHOP;
    });
    return;
  }
  for (const port of [5173, 5174, 5175]) {
    try {
      await fetch(`http://${host}:${port}/`, {
        mode: "no-cors",
        signal: AbortSignal.timeout(1200),
      });
      SHOP = `http://${host}:${port}`;
      document.querySelectorAll("[data-shop-link]").forEach((a) => {
        a.href = SHOP;
      });
      return;
    } catch {
      /* try next port */
    }
  }
}

const ADMIN_PRODUCTS = "/api/admin/products";

let categories = [];
/** Current page of the products table (slim rows from the server, not the whole catalogue). */
let products = [];
let productsTotal = 0;
let productsTotalExact = true;
let inventoryRows = [];
let inventoryTotal = 0;
let inventoryPage = 1;
const INVENTORY_PAGE_SIZE = 100;
/** Server-side aggregates (inventory counts, per-category counts, dashboard lists). */
let adminStats = null;
function displayedProductCount() {
  return Number(adminStats?.products ?? productsTotal ?? 0);
}
/** Every slim product row seen in any list, for lookups by id (stock +/-, delete titles). */
const productCache = new Map();
let heroSlides = [];
let orders = [];
let suppliers = [];
let packagingMaterials = [];
let packagingTableReady = true;
let appNotifications = [];
let editingNotificationId = null;
let editingOrderId = null;
let editingId = null;
let editingHeroId = null;
let editingSupplierId = null;
let editingPackagingId = null;
let currentView = "dashboard";
let confirmCallback = null;
let lastRefresh = null;
let productsPage = 1;
let ordersPage = 1;
let productsPageSize = 50;
let ordersPageSize = 50;
// Primary-key sorting is indexed on every deployment and keeps the first admin
// view responsive even before the optional performance migration is installed.
let productsSort = { key: "id", dir: "desc" };
const selectedProductIds = new Set();
let showInactiveHero = false;
let orderAlertsMuted = localStorage.getItem("os_admin_order_mute") === "1";
let knownPlacedOrderIds = new Set();
let orderPollTimer = null;
let pendingAlertOrderId = null;
const ORDER_POLL_MS = 12_000;

const CHART_PALETTE = [
  "#2e5e4a",
  "#3d7a62",
  "#b4cf5a",
  "#e8b82a",
  "#5c8f75",
  "#1a3d31",
  "#9cb84a",
  "#c99a1a",
  "#6b9268",
  "#244a3b",
  "#d4a017",
  "#8fa88a",
];

let dashboardCharts = {};

function destroyDashboardCharts() {
  Object.values(dashboardCharts).forEach((chart) => {
    try {
      chart?.destroy();
    } catch {
      /* ignore */
    }
  });
  dashboardCharts = {};
}

function buildCategoryPieSlices() {
  const counts = new Map();
  for (const [id, n] of Object.entries(categoryCounts())) {
    counts.set(id, { label: `${catIcon(id)} ${catName(id)}`, count: n });
  }
  const sorted = [...counts.values()].sort((a, b) => b.count - a.count);
  const topN = 7;
  const top = sorted.slice(0, topN);
  const rest = sorted.slice(topN);
  const labels = top.map((x) => x.label);
  const data = top.map((x) => x.count);
  if (rest.length) {
    labels.push("Other");
    data.push(rest.reduce((s, x) => s + x.count, 0));
  }
  return { labels, data };
}

function renderDashboardPieChart(canvasId, emptyId, labels, data, extra = {}) {
  const canvas = $(canvasId);
  const emptyEl = emptyId ? $(emptyId) : null;
  if (!canvas) return;

  const total = data.reduce((s, n) => s + n, 0);
  if (total === 0) {
    if (dashboardCharts[canvasId]) {
      dashboardCharts[canvasId].destroy();
      delete dashboardCharts[canvasId];
    }
    canvas.style.display = "none";
    if (emptyEl) {
      emptyEl.hidden = false;
    }
    return;
  }

  canvas.style.display = "";
  if (emptyEl) emptyEl.hidden = true;

  if (typeof Chart === "undefined") {
    if (emptyEl) {
      emptyEl.textContent = "Charts library loading… refresh the page.";
      emptyEl.hidden = false;
    }
    return;
  }

  if (dashboardCharts[canvasId]) {
    dashboardCharts[canvasId].destroy();
  }

  const colors =
    extra.colors ?? labels.map((_, i) => CHART_PALETTE[i % CHART_PALETTE.length]);

  dashboardCharts[canvasId] = new Chart(canvas, {
    type: "doughnut",
    data: {
      labels,
      datasets: [
        {
          data,
          backgroundColor: colors,
          borderColor: "#ffffff",
          borderWidth: 2,
          hoverOffset: 6,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: extra.cutout ?? "55%",
      plugins: {
        legend: {
          position: "bottom",
          labels: {
            boxWidth: 10,
            boxHeight: 10,
            padding: 10,
            font: { family: "'DM Sans', system-ui, sans-serif", size: 11 },
            color: "#3d423c",
          },
        },
        tooltip: {
          backgroundColor: "#1a3d31",
          titleFont: { family: "'DM Sans', system-ui, sans-serif", weight: "600" },
          bodyFont: { family: "'DM Sans', system-ui, sans-serif" },
          padding: 10,
          callbacks: {
            label(ctx) {
              const v = ctx.parsed ?? 0;
              const pct = total > 0 ? ((v / total) * 100).toFixed(1) : 0;
              return ` ${ctx.label}: ${v.toLocaleString()} (${pct}%)`;
            },
          },
        },
      },
    },
  });
}

function computeStockPieBuckets() {
  const s = computeStats();
  return { healthy: s.healthy, low: Math.max(0, s.live - s.healthy), out: s.out };
}

function renderDashboardCharts(stats, orderStats) {
  destroyDashboardCharts();

  const cat = buildCategoryPieSlices();
  renderDashboardPieChart("chartCategoryPie", "chartCategoryPieEmpty", cat.labels, cat.data);

  const stock = computeStockPieBuckets();
  renderDashboardPieChart(
    "chartStockPie",
    null,
    ["In stock (>10)", "Low (1–10)", "Out of stock"],
    [stock.healthy, stock.low, stock.out],
    { colors: ["#2e5e4a", "#e8b82a", "#b42318"] }
  );

  const statusCounts = {};
  for (const key of Object.keys(ORDER_STATUS_LABELS)) statusCounts[key] = 0;
  orders.forEach((o) => {
    statusCounts[o.status] = (statusCounts[o.status] ?? 0) + 1;
  });
  const orderLabels = [];
  const orderData = [];
  for (const [id, label] of Object.entries(ORDER_STATUS_LABELS)) {
    const n = statusCounts[id] || 0;
    if (n > 0) {
      orderLabels.push(label);
      orderData.push(n);
    }
  }
  renderDashboardPieChart("chartOrdersPie", "chartOrdersPieEmpty", orderLabels, orderData);

  const supCounts = { pending: 0, approved: 0, suspended: 0, rejected: 0 };
  suppliers.forEach((s) => {
    supCounts[s.status] = (supCounts[s.status] ?? 0) + 1;
  });
  renderDashboardPieChart(
    "chartSuppliersPie",
    "chartSuppliersPieEmpty",
    ["Approved", "Pending", "Suspended", "Rejected"],
    [supCounts.approved, supCounts.pending, supCounts.suspended, supCounts.rejected],
    { colors: ["#2e5e4a", "#e8b82a", "#6b7280", "#b42318"] }
  );

  const daily = buildDailyBuckets(14);
  renderCartesianChart("chartRevenueLine", "chartRevenueLineEmpty", {
    labels: daily.labels,
    datasets: [{
      label: "Revenue",
      data: daily.revenue,
      borderColor: "#2e5e4a",
      backgroundColor: "rgba(46,94,74,0.12)",
      fill: true,
      tension: 0.35,
      pointRadius: 3,
      pointBackgroundColor: "#2e5e4a",
    }],
    type: "line",
    tooltipCallbacks: {
      label(ctx) {
        return ` ${formatMoney(ctx.parsed.y)}`;
      },
    },
  });

  renderCartesianChart("chartOrdersBar", "chartOrdersBarEmpty", {
    labels: daily.labels,
    datasets: [{
      label: "Orders",
      data: daily.counts,
      backgroundColor: "#2e5e4a",
      borderRadius: 6,
    }],
    type: "bar",
  });

  const catRev = buildCategoryRevenue();
  renderHorizontalBarChart(
    "chartCategoryRevenue",
    "chartCategoryRevenueEmpty",
    catRev.labels,
    catRev.data,
    "#2e5e4a"
  );

  const topP = buildTopProducts(8);
  renderHorizontalBarChart(
    "chartTopProducts",
    "chartTopProductsEmpty",
    topP.labels,
    topP.data,
    "#374151"
  );

  const daily30 = buildDailyBuckets(30);
  const aov = daily30.revenue.map((r, i) =>
    daily30.counts[i] > 0 ? Math.round(r / daily30.counts[i]) : 0
  );
  renderCartesianChart("chartAnalyticsRevenue", null, {
    labels: daily30.labels,
    datasets: [{
      label: "Revenue",
      data: daily30.revenue,
      borderColor: "#2e5e4a",
      backgroundColor: "rgba(46,94,74,0.1)",
      fill: true,
      tension: 0.3,
    }],
    type: "line",
    tooltipCallbacks: { label: (ctx) => ` ${formatMoney(ctx.parsed.y)}` },
  });
  renderCartesianChart("chartAovLine", null, {
    labels: daily30.labels,
    datasets: [{
      label: "AOV",
      data: aov,
      borderColor: "#e8b82a",
      backgroundColor: "rgba(232,184,42,0.15)",
      fill: true,
      tension: 0.3,
    }],
    type: "line",
    tooltipCallbacks: { label: (ctx) => ` ${formatMoney(ctx.parsed.y)}` },
  });
}

const LEGACY_CATEGORY_MAP = {
  fruit: "fresh-fruits",
  berries: "fresh-fruits",
  citrus: "fresh-fruits",
  tropical: "fresh-fruits",
  vegetables: "fresh-vegetables",
  "salad-herbs": "fresh-vegetables",
  "root-veg": "roots-and-tubers",
  "root-crops-and-tubers": "roots-and-tubers",
};

const $ = (id) => document.getElementById(id);

const viewTitles = {
  dashboard: "Dashboard",
  analytics: "Analytics",
  products: "Products",
  inventory: "Inventory",
  catalog: "Categories",
  categories: "Category banners",
  hero: "Hero carousel",
  "kitchen-collage": "Kitchen collage",
  notifications: "Notifications",
  orders: "Orders",
  support: "Support chat",
  suppliers: "Suppliers",
  medconnect: "MedConnect",
  packaging: "Packaging",
  customers: "Customers",
  integrations: "Integrations",
  settings: "Settings",
};

const viewBreadcrumbs = {
  dashboard: ["Home"],
  analytics: ["Home", "Analytics"],
  products: ["Home", "Catalogue", "Products"],
  inventory: ["Home", "Catalogue", "Inventory"],
  packaging: ["Home", "Catalogue", "Packaging"],
  catalog: ["Home", "Catalogue", "Categories"],
  categories: ["Home", "Storefront", "Category banners"],
  hero: ["Home", "Storefront", "Hero carousel"],
  "kitchen-collage": ["Home", "Storefront", "Kitchen collage"],
  notifications: ["Home", "Storefront", "Notifications"],
  suppliers: ["Home", "Marketplace", "Suppliers"],
  medconnect: ["Home", "Marketplace", "MedConnect"],
  orders: ["Home", "Sales", "Orders"],
  support: ["Home", "Sales", "Support chat"],
  customers: ["Home", "Sales", "Customers"],
  integrations: ["Home", "System", "Integrations"],
  settings: ["Home", "System", "Settings"],
};

function updatePageHeader() {
  const name = currentView;
  const title = viewTitles[name] || name;
  const crumbs = viewBreadcrumbs[name] || ["Home", title];
  const bc = $("breadcrumbs");
  if (bc) {
    bc.innerHTML = crumbs
      .map((c, i) => {
        const isLast = i === crumbs.length - 1;
        if (isLast) return `<span class="current">${escapeHtml(c)}</span>`;
        const viewKey = Object.entries(viewBreadcrumbs).find(([, v]) => v[v.length - 1] === c)?.[0];
        if (i === 0) {
          return `<button type="button" data-view="dashboard">${escapeHtml(c)}</button><span class="sep">›</span>`;
        }
        if (viewKey) {
          return `<button type="button" data-view="${viewKey}">${escapeHtml(c)}</button><span class="sep">›</span>`;
        }
        return `<span>${escapeHtml(c)}</span><span class="sep">›</span>`;
      })
      .join("");
    bc.querySelectorAll("[data-view]").forEach((btn) => {
      btn.addEventListener("click", () => switchView(btn.dataset.view));
    });
  }
  const pt = $("pageTitle");
  if (pt) pt.textContent = title;
  const meta = $("pageMeta");
  if (meta) meta.innerHTML = buildPageMeta(name);
}

function buildPageMeta(view) {
  const stats = computeStats();
  const os = computeOrderStats();
  const approved = suppliers.filter((s) => s.status === "approved").length;
  const pending = suppliers.filter((s) => s.status === "pending").length;
  const refreshed = lastRefresh
    ? ` · Updated ${lastRefresh.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`
    : "";
  const maps = {
    dashboard: `<strong>${displayedProductCount().toLocaleString()}</strong> products · <strong>${orders.length}</strong> orders · <strong>${formatMoney(os.revenue)}</strong> revenue · <strong>${suppliers.length}</strong> suppliers · <strong>${packagingMaterials.length}</strong> packaging${refreshed}`,
    analytics: `<strong>${formatMoney(os.revenue)}</strong> total revenue · <strong>${os.delivered}</strong> delivered · <strong>${os.placed}</strong> awaiting action`,
    products: `<strong>${stats.live}</strong> live · <strong>${stats.low}</strong> low stock · <strong>${stats.out}</strong> out of stock`,
    inventory: `<strong>${stats.units.toLocaleString()}</strong> units on hand · stock value <strong>${formatMoney(stats.value)}</strong>`,
    packaging: `<strong>${packagingMaterials.length}</strong> materials · <strong>${packagingMaterials.filter((m) => m.lowStock).length}</strong> low · <strong>${packagingMaterials.filter((m) => m.outOfStock).length}</strong> out`,
    suppliers: `<strong>${suppliers.length}</strong> sellers · <strong>${approved}</strong> approved · <strong>${pending}</strong> pending review`,
    orders: `<strong>${os.total}</strong> orders · <strong>${os.placed}</strong> new · <strong>${formatMoney(os.revenue)}</strong> revenue`,
    customers: `<strong>${getCustomers().length}</strong> customers from order history`,
    catalog: `<strong>${categories.length}</strong> categories in catalogue`,
    settings: `Store admin · API at <code>${location.origin}/api</code>`,
    hero: `<strong>${heroSlides.filter((s) => s.active).length}</strong> active slides`,
    notifications: `<strong>${appNotifications.filter((n) => n.active).length}</strong> active · <strong>${appNotifications.length}</strong> total sent`,
    categories: `<strong>${categories.length}</strong> category banners`,
  };
  return maps[view] || `${displayedProductCount().toLocaleString()} products · ${orders.length} orders${refreshed}`;
}

function renderKpiCard({ icon, iconClass, label, value, sub, trend }) {
  return `
    <div class="kpi-card">
      <div class="kpi-card-top">
        <div class="kpi-icon ${iconClass}">${icon}</div>
        ${trend ? `<span class="kpi-trend ${trend.cls}">${trend.text}</span>` : ""}
      </div>
      <div class="kpi-label">${escapeHtml(label)}</div>
      <div class="kpi-value">${value}</div>
      ${sub ? `<div class="kpi-sub">${escapeHtml(sub)}</div>` : ""}
    </div>`;
}

function buildDailyBuckets(days = 14) {
  const labels = [];
  const revenue = [];
  const counts = [];
  const now = new Date();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(d.getDate() - i);
    const key = d.toISOString().slice(0, 10);
    labels.push(d.toLocaleDateString("en-GB", { day: "numeric", month: "short" }));
    let dayRev = 0;
    let dayCount = 0;
    for (const o of orders) {
      if (o.status === "cancelled") continue;
      const oDay = (o.created_at || "").slice(0, 10);
      if (oDay === key) {
        dayRev += Number(o.total || 0);
        dayCount += 1;
      }
    }
    revenue.push(dayRev);
    counts.push(dayCount);
  }
  return { labels, revenue, counts };
}

function buildCategoryRevenue() {
  const byCat = new Map();
  const productCat = new Map(
    [...productCache.values()].map((p) => [p.id, normalizeCategoryId(p.category)])
  );
  for (const o of orders) {
    if (o.status === "cancelled") continue;
    for (const item of o.order_items || []) {
      const catId = productCat.get(item.product_id) || "uncategorized";
      const name = catName(catId);
      const prev = byCat.get(catId) || { label: name, rev: 0 };
      prev.rev += Number(item.line_total || 0);
      byCat.set(catId, prev);
    }
  }
  const sorted = [...byCat.values()].sort((a, b) => b.rev - a.rev).slice(0, 8);
  return { labels: sorted.map((x) => x.label), data: sorted.map((x) => x.rev) };
}

function buildTopProducts(limit = 8) {
  const sales = new Map();
  for (const o of orders) {
    if (o.status === "cancelled") continue;
    for (const item of o.order_items || []) {
      const prev = sales.get(item.product_id) || { title: item.product_title, qty: 0 };
      prev.qty += Number(item.quantity);
      sales.set(item.product_id, prev);
    }
  }
  const top = [...sales.values()].sort((a, b) => b.qty - a.qty).slice(0, limit);
  return {
    labels: top.map((x) => (x.title.length > 22 ? x.title.slice(0, 20) + "…" : x.title)),
    data: top.map((x) => x.qty),
  };
}

function renderCartesianChart(canvasId, emptyId, { labels, datasets, type = "line", options = {} }) {
  const canvas = $(canvasId);
  const emptyEl = emptyId ? $(emptyId) : null;
  if (!canvas) return;
  const hasData = datasets.some((ds) => ds.data.some((v) => v > 0));
  if (!hasData) {
    if (dashboardCharts[canvasId]) {
      dashboardCharts[canvasId].destroy();
      delete dashboardCharts[canvasId];
    }
    canvas.style.display = "none";
    if (emptyEl) emptyEl.hidden = false;
    return;
  }
  canvas.style.display = "";
  if (emptyEl) emptyEl.hidden = true;
  if (typeof Chart === "undefined") return;
  if (dashboardCharts[canvasId]) dashboardCharts[canvasId].destroy();
  dashboardCharts[canvasId] = new Chart(canvas, {
    type,
    data: { labels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      indexAxis: options.indexAxis,
      plugins: {
        legend: { display: datasets.length > 1, position: "top", labels: { boxWidth: 10, font: { size: 11 } } },
        tooltip: {
          backgroundColor: "#2e5e4a",
          padding: 10,
          callbacks: options.tooltipCallbacks || {},
        },
      },
      scales: type !== "doughnut" && type !== "pie" ? {
        x: { grid: { display: options.indexAxis === "y" }, ticks: { font: { size: 10 }, maxRotation: 0 } },
        y: { beginAtZero: true, grid: { color: options.indexAxis === "y" ? "transparent" : "#f3f4f6" }, ticks: { font: { size: 10 } } },
      } : undefined,
      ...(options.chartOptions || {}),
    },
  });
}

function renderHorizontalBarChart(canvasId, emptyId, labels, data, color = "#2e5e4a") {
  renderCartesianChart(canvasId, emptyId, {
    labels,
    datasets: [{ data, backgroundColor: color, borderRadius: 6 }],
    type: "bar",
    indexAxis: "y",
  });
}

function normalizeCategoryId(raw) {
  if (!raw?.trim()) return "uncategorized";
  const trimmed = raw.trim();
  const mapped = LEGACY_CATEGORY_MAP[trimmed] ?? trimmed;
  if (categories.some((c) => c.id === mapped)) return mapped;
  const byName = categories.find((c) => c.name.toLowerCase() === mapped.toLowerCase());
  return byName?.id ?? mapped;
}

function categoryMatchAliases(categoryId) {
  const normalized = normalizeCategoryId(categoryId);
  const aliases = new Set([normalized, categoryId.trim()]);
  for (const [legacy, target] of Object.entries(LEGACY_CATEGORY_MAP)) {
    if (target === normalized) aliases.add(legacy);
  }
  return [...aliases];
}

function productMatchesCategory(productCategory, filterCategoryId) {
  if (!filterCategoryId) return true;
  const raw = (productCategory ?? "").trim();
  if (!raw) return false;
  const aliases = categoryMatchAliases(filterCategoryId);
  if (aliases.includes(raw)) return true;
  return normalizeCategoryId(raw) === normalizeCategoryId(filterCategoryId);
}

function paginate(items, page, size) {
  const total = items.length;
  const pages = Math.max(1, Math.ceil(total / size));
  const safePage = Math.min(Math.max(1, page), pages);
  const start = (safePage - 1) * size;
  return { items: items.slice(start, start + size), page: safePage, pages, total };
}

function renderPagination(elId, metaId, { page, pages, total }, onPage) {
  const el = $(elId);
  const meta = $(metaId);
  if (meta) meta.textContent = `${total.toLocaleString()} total · page ${page} of ${pages}`;
  if (!el) return;
  if (pages <= 1) {
    el.innerHTML = "";
    return;
  }
  const btns = [];
  btns.push(`<button type="button" class="btn btn-secondary btn-sm" data-page="${page - 1}" ${page <= 1 ? "disabled" : ""}>Prev</button>`);
  const start = Math.max(1, page - 2);
  const end = Math.min(pages, page + 2);
  for (let i = start; i <= end; i++) {
    btns.push(`<button type="button" class="btn btn-secondary btn-sm${i === page ? " active" : ""}" data-page="${i}">${i}</button>`);
  }
  btns.push(`<button type="button" class="btn btn-secondary btn-sm" data-page="${page + 1}" ${page >= pages ? "disabled" : ""}>Next</button>`);
  el.innerHTML = btns.join("");
  el.querySelectorAll("[data-page]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = Number(btn.dataset.page);
      if (next >= 1 && next <= pages) onPage(next);
    });
  });
}

function updateTopbarMeta() {
  updatePageHeader();
}

function renderDashBrowse() {
  const el = $("dashBrowse");
  if (!el) return;
  const os = computeOrderStats();
  const pending = suppliers.filter((s) => s.status === "pending").length;
  const items = [
    { view: "products", icon: "📦", cls: "c0", name: "Products", count: `${displayedProductCount().toLocaleString()} listings` },
    { view: "orders", icon: "🛒", cls: "c1", name: "Orders", count: `${os.placed} awaiting` },
    { view: "packaging", icon: "🥡", cls: "c3", name: "Packaging", count: `${packagingMaterials.filter((m) => m.lowStock || m.outOfStock).length} need restock` },
    { view: "suppliers", icon: "🏪", cls: "c2", name: "Suppliers", count: `${pending} pending` },
    { view: "inventory", icon: "📊", cls: "c3", name: "Inventory", count: `${computeStats().low} low stock` },
    { view: "customers", icon: "👥", cls: "c4", name: "Customers", count: `${getCustomers().length} accounts` },
  ];
  el.innerHTML = items
    .map(
      (it) => `
    <button type="button" class="browse-card" data-view="${it.view}">
      <span class="browse-card-icon ${it.cls}">${it.icon}</span>
      <div><strong>${it.name}</strong><span>${it.count}</span></div>
    </button>`
    )
    .join("");
  el.querySelectorAll("[data-view]").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });
}

function renderDashKpis() {
  const stats = computeStats();
  const os = computeOrderStats();
  const approved = suppliers.filter((s) => s.status === "approved").length;
  const aov = os.total > 0 ? Math.round(os.revenue / orders.filter((o) => o.status !== "cancelled").length) : 0;
  const el = $("dashKpis");
  if (!el) return;
  el.innerHTML = [
    renderKpiCard({ icon: "💰", iconClass: "green", label: "Revenue", value: formatMoney(os.revenue), sub: "All non-cancelled orders" }),
    renderKpiCard({ icon: "🛒", iconClass: "blue", label: "Orders", value: os.total, sub: `${os.placed} new · ${os.delivered} delivered` }),
    renderKpiCard({ icon: "📦", iconClass: "teal", label: "Products", value: displayedProductCount().toLocaleString(), sub: `${stats.live} live on shop` }),
    renderKpiCard({ icon: "🏪", iconClass: "purple", label: "Suppliers", value: suppliers.length, sub: `${approved} approved sellers` }),
    renderKpiCard({ icon: "⚠️", iconClass: "amber", label: "Low stock", value: stats.low, sub: `${stats.out} out of stock` }),
    renderKpiCard({ icon: "📈", iconClass: "green", label: "Avg order", value: aov ? formatMoney(aov) : "—", sub: "Order value (AOV)" }),
  ].join("");
}

function updateNavBadges() {
  const pc = $("navProductsCount");
  if (pc) pc.textContent = displayedProductCount().toLocaleString();
  const placed = orders.filter((o) => o.status === "placed").length;
  const ob = $("navOrdersBadge");
  if (ob) {
    if (placed > 0) {
      ob.textContent = String(placed);
      ob.style.display = "";
    } else {
      ob.style.display = "none";
    }
  }
  const pending = suppliers.filter((s) => s.status === "pending").length;
  const sb = $("navSuppliersBadge");
  if (sb) {
    if (pending > 0) {
      sb.textContent = String(pending);
      sb.style.display = "";
    } else {
      sb.style.display = "none";
    }
  }
  const packagingAlert = packagingMaterials.filter((m) => m.lowStock || m.outOfStock).length;
  const pb = $("navPackagingBadge");
  if (pb) {
    if (packagingAlert > 0) {
      pb.textContent = String(packagingAlert);
      pb.style.display = "";
    } else {
      pb.style.display = "none";
    }
  }
}

const ORDER_STATUS_LABELS = {
  placed: "Placed",
  confirmed: "Confirmed",
  packed: "Packed",
  out_for_delivery: "Out for delivery",
  delivered: "Delivered",
  cancelled: "Cancelled",
};

const PACKAGING_TYPE_LABELS = {
  cooler_bag: "Cooler bag",
  paper_bag: "Paper bag",
  crate: "Crate",
  box: "Box",
  ice_pack: "Ice pack",
  wrap: "Wrap",
  label: "Label",
  other: "Other",
};

const SUPPLIER_STATUS_LABELS = {
  pending: "Pending",
  approved: "Approved",
  suspended: "Suspended",
  rejected: "Rejected",
};

function supplierStatusBadge(status) {
  const label = SUPPLIER_STATUS_LABELS[status] ?? status;
  const cls =
    status === "approved"
      ? "badge-in"
      : status === "pending"
        ? "badge-low"
        : status === "suspended"
          ? "badge-out"
          : "badge-out";
  return `<span class="badge ${cls}">${escapeHtml(label)}</span>`;
}

function supplierName(id) {
  if (!id) return "One Source";
  const s = suppliers.find((x) => x.id === id);
  return s?.businessName ?? id;
}

const addProductBtnDefaultHtml = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg><span>Add product</span>`;
const addHeroBtnHtml = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg><span>Add slide</span>`;
const addSupplierBtnHtml = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg><span>Add supplier</span>`;
const addPackagingBtnHtml = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg><span>Add packaging</span>`;
const addNotificationBtnHtml = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/><line x1="12" y1="2" x2="12" y2="5"/></svg><span>Send notification</span>`;

function setLoading(on) {
  $("loading").classList.toggle("show", on);
}

function toast(msg, isError = false) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.toggle("error", isError);
  el.classList.add("show");
  setTimeout(() => el.classList.remove("show"), 3200);
}

function showError(msg) {
  const b = $("errorBanner");
  if (msg) {
    b.textContent = msg;
    b.classList.add("show");
  } else {
    b.classList.remove("show");
  }
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/"/g, "&quot;");
}

function formatMoney(n) {
  return "USh " + Number(n).toLocaleString("en-UG", { maximumFractionDigits: 0 });
}

function orderStatusBadge(status) {
  const map = {
    placed: "badge-placed",
    confirmed: "badge-confirmed",
    packed: "badge-delivery",
    out_for_delivery: "badge-delivery",
    delivered: "badge-delivered",
    cancelled: "badge-cancelled",
  };
  const cls = map[status] || "badge-placed";
  const label = ORDER_STATUS_LABELS[status] || status;
  return `<span class="badge ${cls}">${escapeHtml(label)}</span>`;
}

function orderTypeBadge(order) {
  const isExport = order.order_type === "export";
  return `<span class="badge ${isExport ? "badge-confirmed" : "badge-delivery"}">${
    isExport ? "✈ Export" : "Shop"
  }</span>`;
}

function formatDateTime(iso) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function shortOrderId(id) {
  return id ? String(id).slice(0, 8) : "";
}

function stockBadge(p) {
  if (!p.inStock || p.stockQuantity <= 0)
    return '<span class="badge badge-out">Out of stock</span>';
  if (p.stockQuantity <= 10)
    return '<span class="badge badge-low">Low stock</span>';
  return '<span class="badge badge-ok">In stock</span>';
}

function catName(id) {
  return categories.find((c) => c.id === id)?.name ?? id;
}

function catIcon(id) {
  return categories.find((c) => c.id === id)?.icon ?? "📦";
}

const DB_TIMEOUT_MESSAGE =
  "The database took too long to answer — try again, or narrow your search/filters.";

/** Turn a failed response into an Error with a message that's fine to show the admin. */
function apiError(res, data) {
  let msg =
    data?.error ||
    (Array.isArray(data?.details) ? data.details.join(", ") : "") ||
    res.statusText ||
    `Request failed (${res.status})`;
  if (data?.code === "DB_TIMEOUT" || /statement timeout|canceling statement/i.test(msg)) {
    msg = DB_TIMEOUT_MESSAGE;
  }
  const err = new Error(msg);
  err.status = res.status;
  return err;
}

/** fetch() + JSON; network failures are flagged so only they get the "start the server" hint. */
async function fetchJson(url, opts = {}) {
  let res;
  try {
    res = await fetch(url, { headers: { "Content-Type": "application/json" }, ...opts });
  } catch (e) {
    const err = new Error("Cannot reach the API server");
    err.network = true;
    err.cause = e;
    throw err;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw apiError(res, data);
  return data;
}

function describeLoadError(e) {
  const msg = e?.message || "Cannot reach the API server";
  const local = ["localhost", "127.0.0.1"].includes(location.hostname);
  return e?.network && local ? `${msg} — Run: cd server && npm run dev` : msg;
}

async function api(path, opts = {}) {
  return fetchJson(API + path, opts);
}

function slimProduct(p) {
  if (!p) return p;
  const { details: _details, description: _description, ...rest } = p;
  return rest;
}

function cacheProducts(list) {
  for (const p of list ?? []) productCache.set(p.id, slimProduct(p));
}

function productFilterParams() {
  return {
    q: $("searchProducts")?.value?.trim() ?? "",
    category: $("filterCategory")?.value ?? "",
    stock: $("filterStock")?.value ?? "",
    prime: $("filterPrime")?.value ?? "",
    sale: $("filterSale")?.value ?? "",
    supplier: $("filterSupplier")?.value ?? "",
    sort: productsSort.key,
    dir: productsSort.dir,
  };
}

async function fetchAdminProducts(params) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== "" && v != null) qs.set(k, String(v));
  }
  const data = await fetchJson(`${ADMIN_PRODUCTS}?${qs}`);
  cacheProducts(data.products);
  return data;
}

/** Walk every page of a filtered list (for CSV export). Each request stays small. */
async function fetchAllAdminProducts(filters, onProgress) {
  const pageSize = 500;
  const all = [];
  for (let page = 1; ; page++) {
    const data = await fetchAdminProducts({ ...filters, sort: "id", dir: "asc", page, pageSize });
    all.push(...data.products);
    onProgress?.(all.length, data.total);
    if (data.products.length < pageSize) break;
  }
  return all;
}

let productsRequestSeq = 0;
async function refreshProductsTable() {
  const seq = ++productsRequestSeq;
  productsPageSize = Number($("productsPageSize")?.value || 50);
  const meta = $("productsTableMeta");
  if (meta) meta.textContent = "Loading…";
  try {
    const data = await fetchAdminProducts({
      ...productFilterParams(),
      page: productsPage,
      pageSize: productsPageSize,
    });
    if (seq !== productsRequestSeq) return;
    products = data.products;
    productsTotal = data.total;
    productsTotalExact = data.totalExact !== false;
    const pages = Math.max(1, Math.ceil(productsTotal / productsPageSize));
    if (productsPage > pages && productsTotal > 0) {
      productsPage = pages;
      return refreshProductsTable();
    }
    renderProductsTable();
  } catch (e) {
    if (seq !== productsRequestSeq) return;
    products = [];
    productsTotal = 0;
    renderProductsTable(describeLoadError(e));
    throw e;
  }
}

let inventoryRequestSeq = 0;
async function refreshInventory() {
  const seq = ++inventoryRequestSeq;
  const stockSel = $("filterInvStock")?.value;
  try {
    const data = await fetchAdminProducts({
      q: $("searchInventory")?.value?.trim() ?? "",
      stock: stockSel === "low" || stockSel === "out" ? stockSel : "",
      sort: "id",
      dir: "desc",
      page: inventoryPage,
      pageSize: INVENTORY_PAGE_SIZE,
    });
    if (seq !== inventoryRequestSeq) return;
    inventoryRows = data.products;
    inventoryTotal = data.total;
    renderInventory();
  } catch (e) {
    if (seq !== inventoryRequestSeq) return;
    inventoryRows = [];
    inventoryTotal = 0;
    renderInventory(describeLoadError(e));
    throw e;
  }
}

function debounce(fn, ms) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

async function loadAdminStats({ fresh = false } = {}) {
  const pill = $("apiStatus");
  const text = $("apiStatusText");
  try {
    const data = await fetchJson(fresh ? `${ADMIN_STATS}?fresh=1` : ADMIN_STATS);
    adminStats = data;
    cacheProducts(data.attention);
    cacheProducts(data.recentProducts);
    pill.className = "status-pill ok";
    text.textContent = `Live · ${Number(data.products ?? 0).toLocaleString()} products · ${data.orders} orders · ${formatMoney(data.ordersSummary?.revenue ?? 0)} revenue`;
    return data;
  } catch (e) {
    pill.className = "status-pill err";
    text.textContent = e.network ? "Cannot reach API" : e.message;
    throw e;
  }
}

async function loadExactProductCount() {
  const data = await fetchJson(ADMIN_PRODUCT_COUNT);
  const count = Number(data.products ?? 0);
  productsTotal = count;
  productsTotalExact = true;
  if (adminStats) adminStats.products = count;
  renderAll();
  return count;
}

async function checkHealth() {
  await loadAdminStats().catch(() => {});
}

/** Categories of products that appear in orders (for revenue-by-category charts). */
async function cacheOrderedProducts() {
  const ids = new Set();
  for (const o of orders) {
    for (const item of o.order_items || []) {
      if (item.product_id && !productCache.has(item.product_id)) ids.add(item.product_id);
    }
  }
  const list = [...ids];
  for (let i = 0; i < list.length; i += 100) {
    const chunk = list.slice(i, i + 100);
    await fetchAdminProducts({ ids: chunk.join(","), page: 1, pageSize: chunk.length });
  }
}

/** Product counts keyed by the admin's normalized category id. */
function categoryCounts() {
  const out = {};
  for (const [raw, n] of Object.entries(adminStats?.categoryCounts ?? {})) {
    const id = normalizeCategoryId(raw);
    out[id] = (out[id] ?? 0) + n;
  }
  return out;
}

function computeStats() {
  const inv = adminStats?.inventory ?? {};
  return {
    total: displayedProductCount(),
    live: inv.live ?? 0,
    out: inv.out ?? 0,
    low: inv.low ?? 0,
    healthy: inv.healthy ?? 0,
    value: inv.stockValue ?? 0,
    units: inv.units ?? 0,
  };
}

function renderStatsHtml(stats, prefix = "") {
  return `
    <div class="stat-card accent">
      <div class="label">Total products</div>
      <div class="value">${Number(stats.total).toLocaleString()}</div>
      <div class="sub">In catalogue</div>
    </div>
    <div class="stat-card accent">
      <div class="label">Live on shop</div>
      <div class="value">${stats.live}</div>
      <div class="sub">In stock & visible</div>
    </div>
    <div class="stat-card warn">
      <div class="label">Low stock</div>
      <div class="value">${stats.low}</div>
      <div class="sub">≤ 10 units</div>
    </div>
    <div class="stat-card danger">
      <div class="label">Out of stock</div>
      <div class="value">${stats.out}</div>
      <div class="sub">Hidden from shop</div>
    </div>
    <div class="stat-card">
      <div class="label">Stock value (RRP)</div>
      <div class="value" style="font-size:1.35rem">${formatMoney(stats.value)}</div>
      <div class="sub">${stats.units.toLocaleString()} units on hand</div>
    </div>
  `;
}

function productRow(p, opts = {}) {
  const compact = opts.compact;
  const shopLink = `${SHOP}/product/${p.id}`;
  const checked = selectedProductIds.has(p.id) ? " checked" : "";
  return `
    <tr>
      ${compact ? "" : `<td><input type="checkbox" class="product-select" data-id="${escapeHtml(p.id)}"${checked} /></td>`}
      <td>
        <div class="product-cell">
          <img class="product-thumb" src="${escapeHtml(p.image)}" alt="" loading="lazy" onerror="this.style.opacity=0.3" />
          <div class="product-meta">
            <strong>${escapeHtml(p.title)}</strong>
            <small>${escapeHtml(p.id)}${p.prime ? ' · <span class="badge badge-prime">Prime</span>' : ""}</small>
          </div>
        </div>
      </td>
      <td>${catIcon(p.category)} ${escapeHtml(catName(p.category))}</td>
      <td>${p.supplierId ? `<span class="badge badge-prime" style="background:var(--surface-2);color:var(--text)">${escapeHtml(supplierName(p.supplierId))}</span>` : '<span style="color:var(--muted)">Platform</span>'}</td>
      ${compact ? "" : `<td>${formatMoney(p.price)}</td>`}
      ${compact ? "" : `<td>${p.originalPrice ? formatMoney(p.originalPrice) : "—"}</td>`}
      ${compact ? "" : `<td>★ ${p.rating} <small style="color:var(--muted)">(${p.reviewCount})</small></td>`}
      <td>
        ${opts.inventory
          ? `<div class="stock-control">
              <button type="button" class="btn btn-secondary btn-sm" onclick="adjustStock('${p.id}', -10)">−10</button>
              <input type="number" min="0" value="${p.stockQuantity}" onchange="quickStock('${p.id}', this.value)" />
              <button type="button" class="btn btn-secondary btn-sm" onclick="adjustStock('${p.id}', 10)">+10</button>
              <button type="button" class="btn btn-ghost btn-sm" onclick="quickStock('${p.id}', 0)">Zero</button>
            </div>`
          : `<input type="number" min="0" value="${p.stockQuantity}" style="width:70px" onchange="quickStock('${p.id}', this.value)" />`}
      </td>
      <td>${stockBadge(p)}</td>
      <td>
        <div class="row-actions">
          <button type="button" class="btn btn-secondary btn-sm" onclick="editProduct('${p.id}')">Edit</button>
          ${!compact ? `<a href="${shopLink}" target="_blank" rel="noopener" class="btn btn-ghost btn-sm">View</a>` : ""}
          ${opts.inventory ? "" : `<button type="button" class="btn btn-ghost btn-sm" onclick="duplicateProduct('${p.id}')">Duplicate</button>`}
          ${opts.inventory ? "" : `<button type="button" class="btn btn-danger btn-sm" onclick="deleteProduct('${p.id}')">Delete</button>`}
        </div>
      </td>
    </tr>`;
}

function computeOrderStats() {
  const total = orders.length;
  const placed = orders.filter((o) => o.status === "placed").length;
  const active = orders.filter((o) =>
    ["confirmed", "out_for_delivery"].includes(o.status)
  ).length;
  const delivered = orders.filter((o) => o.status === "delivered").length;
  const revenue = orders
    .filter((o) => o.status !== "cancelled")
    .reduce((s, o) => s + Number(o.total || 0), 0);
  return { total, placed, active, delivered, revenue };
}

function renderOrderStatsHtml() {
  const s = computeOrderStats();
  return `
    <div class="stat-card accent">
      <div class="label">Total orders</div>
      <div class="value">${s.total}</div>
      <div class="sub">All time</div>
    </div>
    <div class="stat-card accent">
      <div class="label">New / placed</div>
      <div class="value">${s.placed}</div>
      <div class="sub">Needs confirmation</div>
    </div>
    <div class="stat-card warn">
      <div class="label">In progress</div>
      <div class="value">${s.active}</div>
      <div class="sub">Confirmed or delivering</div>
    </div>
    <div class="stat-card">
      <div class="label">Delivered</div>
      <div class="value">${s.delivered}</div>
      <div class="sub">Completed</div>
    </div>
    <div class="stat-card">
      <div class="label">Order value</div>
      <div class="value" style="font-size:1.35rem">${formatMoney(s.revenue)}</div>
      <div class="sub">Excludes cancelled</div>
    </div>
  `;
}

function getFilteredOrders() {
  const q = ($("searchOrders")?.value ?? "").toLowerCase();
  const status = $("filterOrderStatus")?.value ?? "";
  const type = $("filterOrderType")?.value ?? "";
  return orders.filter((o) => {
    if (status && o.status !== status) return false;
    if (type && (o.order_type || "retail") !== type) return false;
    if (
      q &&
      !`${o.full_name} ${o.email} ${o.id} ${o.city} ${o.phone || ""} ${o.district || ""}`
        .toLowerCase()
        .includes(q)
    )
      return false;
    return true;
  });
}

function updateSortHeaders() {
  document.querySelectorAll("th.sortable").forEach((th) => {
    const key = th.dataset.sort;
    th.classList.toggle("sorted", key === productsSort.key);
    const ind = th.querySelector(".sort-ind");
    if (ind) ind.textContent = key === productsSort.key ? (productsSort.dir === "asc" ? "↑" : "↓") : "↕";
  });
}

function renderOrdersTable() {
  const rows = getFilteredOrders();
  ordersPageSize = Number($("ordersPageSize")?.value || 50);
  const { items, page, pages, total } = paginate(rows, ordersPage, ordersPageSize);
  ordersPage = page;
  $("ordersTable").innerHTML =
    items.length === 0
      ? `<tr><td colspan="9" class="empty">${
          orders.length === 0
            ? "No orders yet — they appear here when customers checkout on the shop."
            : "No orders match your filters."
        }</td></tr>`
      : items
              .map((o) => {
            const itemCount = (o.order_items || []).reduce(
              (s, i) => s + Number(i.quantity),
              0
            );
            return `
          <tr>
            <td><strong>#${escapeHtml(shortOrderId(o.id))}</strong><br><small style="color:var(--muted)">${escapeHtml(o.id)}</small></td>
            <td>${orderTypeBadge(o)}</td>
            <td>${escapeHtml(o.full_name)}<br><small>${escapeHtml(o.email)}</small></td>
            <td>${escapeHtml(o.city)}${o.district ? `<br><small>${escapeHtml(o.district)}</small>` : ""}</td>
            <td>${itemCount} ${itemCount === 1 ? "item" : "items"}</td>
            <td><strong>${formatMoney(o.total)}</strong></td>
            <td>${orderStatusBadge(o.status)}</td>
            <td>${formatDateTime(o.created_at)}</td>
            <td><button type="button" class="btn btn-secondary btn-sm" onclick="viewOrder('${o.id}')">View</button></td>
          </tr>`;
              })
              .join("");
  if ($("orderStats")) $("orderStats").innerHTML = renderOrderStatsHtml();
  renderPagination("ordersPagination", "ordersTableMeta", { page, pages, total }, (p) => {
    ordersPage = p;
    renderOrdersTable();
  });
}

async function ordersApi(path, opts = {}) {
  const res = await fetch(ORDERS_API + path, {
    headers: { "Content-Type": "application/json" },
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

async function loadOrders(showToastOnError = false) {
  try {
    const data = await ordersApi("?admin=true");
    orders = data.orders || [];
    renderOrdersTable();
    return true;
  } catch (e) {
    if (showToastOnError) toast(e.message, true);
    orders = [];
    renderOrdersTable();
    return false;
  }
}

function seedOrderAlertBaseline() {
  knownPlacedOrderIds = new Set(
    orders.filter((o) => o.status === "placed").map((o) => o.id)
  );
}

function playOrderRingtone() {
  if (orderAlertsMuted) return;
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const tone = (freq, start, duration, volume = 0.12) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(volume, start);
      gain.gain.exponentialRampToValueAtTime(0.001, start + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + duration + 0.02);
    };
    const t = ctx.currentTime;
    tone(880, t, 0.18);
    tone(1108.73, t + 0.2, 0.18);
    tone(1318.51, t + 0.4, 0.28, 0.1);
    tone(880, t + 0.75, 0.18, 0.08);
    setTimeout(() => ctx.close().catch(() => {}), 1500);
  } catch {
    /* audio blocked until user gesture */
  }
}

function showNewOrderAlert(newOrders) {
  if (!newOrders.length) return;
  const first = newOrders[0];
  pendingAlertOrderId = first.id;
  const banner = $("orderAlertBanner");
  const title = $("orderAlertTitle");
  const text = $("orderAlertText");
  if (!banner) return;
  const count = newOrders.length;
  if (title) {
    title.textContent = count === 1 ? "New order received" : `${count} new orders received`;
  }
  if (text) {
    const extra = count > 1 ? ` (+${count - 1} more)` : "";
    text.textContent = `#${shortOrderId(first.id)} · ${first.full_name} · ${formatMoney(first.total)}${extra}`;
  }
  banner.hidden = false;
}

function dismissOrderAlert() {
  const banner = $("orderAlertBanner");
  if (banner) banner.hidden = true;
  pendingAlertOrderId = null;
}

function updateOrderMuteButton() {
  const btn = $("orderAlertMuteBtn");
  const label = $("orderAlertMuteLabel");
  if (!btn) return;
  btn.classList.toggle("muted", orderAlertsMuted);
  if (label) label.textContent = orderAlertsMuted ? "Alerts off" : "Alerts on";
}

async function pollForNewOrders() {
  try {
    const data = await ordersApi("?admin=true");
    const incoming = data.orders || [];
    const fresh = incoming.filter(
      (o) => o.status === "placed" && !knownPlacedOrderIds.has(o.id)
    );
    for (const o of incoming) {
      if (o.status === "placed") knownPlacedOrderIds.add(o.id);
    }
    if (fresh.length > 0) {
      orders = incoming;
      playOrderRingtone();
      showNewOrderAlert(fresh);
      updateNavBadges();
      if (currentView === "dashboard") renderDashboard();
      if (currentView === "orders") renderOrdersTable();
      toast(
        fresh.length === 1
          ? `New order #${shortOrderId(fresh[0].id)} — ${fresh[0].full_name}`
          : `${fresh.length} new orders received`
      );
    } else {
      orders = incoming;
    }
  } catch {
    /* silent background poll */
  }
}

function startOrderPolling() {
  if (orderPollTimer) clearInterval(orderPollTimer);
  orderPollTimer = setInterval(pollForNewOrders, ORDER_POLL_MS);
}

function stopOrderPolling() {
  if (orderPollTimer) {
    clearInterval(orderPollTimer);
    orderPollTimer = null;
  }
}

function packagingMaterialOptionsHtml(selectedId = "") {
  const active = packagingMaterials.filter((m) => m.active !== false);
  const opts = [
    '<option value="">— No packaging —</option>',
    ...active.map((m) => {
      const stock = m.outOfStock ? " (out)" : m.lowStock ? " (low)" : ` (${m.stockQuantity})`;
      return `<option value="${escapeHtml(m.id)}"${m.id === selectedId ? " selected" : ""}>${escapeHtml(m.name)}${stock}</option>`;
    }),
  ];
  if (selectedId && !active.some((m) => m.id === selectedId)) {
    const inactive = packagingMaterials.find((m) => m.id === selectedId);
    opts.push(
      `<option value="${escapeHtml(selectedId)}" selected>${escapeHtml(inactive?.name || selectedId)} (inactive)</option>`
    );
  }
  return opts.join("");
}

function renderOrderDrawer(order) {
  const items = order.order_items || [];
  const isExport = order.order_type === "export";
  $("orderDrawerTitle").textContent = `${
    isExport ? "Export order" : "Order"
  } #${shortOrderId(order.id)}`;
  $("orderDrawerSubtitle").textContent = `${
    isExport ? "✈ International export · " : ""
  }${formatDateTime(order.created_at)}`;
  $("orderDrawerBody").innerHTML = `
    <div class="form-section">
      <h3>Customer</h3>
      <dl class="order-detail-grid">
        <div><dt>Order type</dt><dd>${orderTypeBadge(order)}</dd></div>
        <div><dt>Name</dt><dd>${escapeHtml(order.full_name)}</dd></div>
        <div><dt>Email</dt><dd>${escapeHtml(order.email)}</dd></div>
        <div><dt>Phone</dt><dd>${escapeHtml(order.phone || "—")}</dd></div>
        <div class="full"><dt>${isExport ? "Export destination" : "Delivery address"}</dt><dd>
          ${escapeHtml(order.address_line1)}${order.address_line2 ? "<br>" + escapeHtml(order.address_line2) : ""}<br>
          ${escapeHtml(order.city)}${order.district ? ", " + escapeHtml(order.district) : ""}
        </dd></div>
        ${
          order.notes
            ? `<div class="full"><dt>Delivery notes</dt><dd>${escapeHtml(order.notes)}</dd></div>`
            : ""
        }
      </dl>
    </div>
    <div class="form-section">
      <h3>Line items (${items.length})</h3>
      <table class="order-items-table">
        <thead><tr><th>Product</th><th>Qty</th><th>Unit</th><th>Line total</th></tr></thead>
        <tbody>
          ${items
            .map(
              (i) => `
            <tr>
              <td>${escapeHtml(i.product_title)}<br><small style="color:var(--muted)">${escapeHtml(i.product_id)}</small></td>
              <td>${i.quantity}</td>
              <td>${formatMoney(i.unit_price)}</td>
              <td>${formatMoney(i.line_total)}</td>
            </tr>`
            )
            .join("")}
        </tbody>
      </table>
    </div>
    <div class="form-section">
      <h3>Totals</h3>
      <dl class="order-detail-grid">
        <div><dt>Subtotal</dt><dd>${formatMoney(order.subtotal)}</dd></div>
        <div><dt>Delivery</dt><dd>${Number(order.delivery_fee) === 0 ? "FREE" : formatMoney(order.delivery_fee)}</dd></div>
        <div><dt>Total</dt><dd><strong>${formatMoney(order.total)}</strong></dd></div>
        <div><dt>Account</dt><dd>${order.user_id ? "Registered user" : "Guest checkout"}</dd></div>
      </dl>
    </div>
    <div class="form-section">
      <h3>Packaging</h3>
      <div class="field">
        <label class="field-label" for="orderPackagingMaterial">Material used</label>
        <select id="orderPackagingMaterial">${packagingMaterialOptionsHtml(order.packaging_material_id || "")}</select>
      </div>
      <div class="field">
        <label class="field-label" for="orderPackagingNotes">Packaging notes</label>
        <textarea id="orderPackagingNotes" rows="2" placeholder="e.g. ice packs ×2">${escapeHtml(order.packaging_notes || "")}</textarea>
      </div>
      ${
        order.packed_at
          ? `<p style="margin:0.5rem 0 0;font-size:0.8rem;color:var(--muted)">Packed at ${escapeHtml(formatDateTime(order.packed_at))}</p>`
          : `<p style="margin:0.5rem 0 0;font-size:0.8rem;color:var(--muted)">Set status to <strong>Packed</strong> to deduct 1 unit from the selected material.</p>`
      }
    </div>
  `;
  const sel = $("orderStatusSelect");
  sel.innerHTML = Object.entries(ORDER_STATUS_LABELS)
    .map(([v, label]) => `<option value="${v}">${label}</option>`)
    .join("");
  sel.value = order.status;
}

function openOrderDrawer() {
  $("drawer").classList.remove("open");
  $("heroDrawer").classList.remove("open");
  $("overlay").classList.add("open");
  $("orderDrawer").classList.add("open");
  document.body.style.overflow = "hidden";
}

function closeOrderDrawer() {
  $("orderDrawer").classList.remove("open");
  editingOrderId = null;
  const errEl = $("orderSaveError");
  if (errEl) {
    errEl.style.display = "none";
    errEl.textContent = "";
  }
  if (
    !$("drawer").classList.contains("open") &&
    !$("heroDrawer").classList.contains("open") &&
    !$("supplierDrawer").classList.contains("open") &&
    !$("packagingDrawer")?.classList.contains("open")
  ) {
    $("overlay").classList.remove("open");
    document.body.style.overflow = "";
  }
}

window.viewOrder = (id) => {
  const o = orders.find((x) => x.id === id);
  if (!o) return;
  editingOrderId = id;
  renderOrderDrawer(o);
  openOrderDrawer();
};

function renderDashboard() {
  const stats = computeStats();
  const os = computeOrderStats();
  renderDashKpis();
  renderDashBrowse();

  const ql = $("dashQuickLinks");
  if (ql) {
    ql.innerHTML = `
      <a class="quick-link-card" href="#" data-view="products"><strong>Add product</strong><span>Create a new listing</span></a>
      <a class="quick-link-card" href="#" data-view="orders"><strong>Review orders</strong><span>${os.placed} awaiting action</span></a>
      <a class="quick-link-card" href="#" data-view="suppliers"><strong>Review suppliers</strong><span>${suppliers.filter((s) => s.status === "pending").length} pending applications</span></a>
      <a class="quick-link-card" href="#" data-view="inventory"><strong>Low stock</strong><span>${stats.low} SKUs need restock</span></a>
      <a class="quick-link-card" href="${SHOP}" target="_blank" rel="noopener"><strong>View shop</strong><span>Open storefront</span></a>
    `;
    ql.querySelectorAll("[data-view]").forEach((a) => {
      a.addEventListener("click", (e) => {
        e.preventDefault();
        switchView(a.dataset.view);
      });
    });
  }

  const byCat = {};
  categories.forEach((c) => (byCat[c.id] = 0));
  Object.assign(byCat, categoryCounts());
  const max = Math.max(1, ...Object.values(byCat));
  $("categoryChart").innerHTML = categories
    .map((c) => {
      const n = byCat[c.id] || 0;
      const pct = (n / max) * 100;
      return `
        <div class="bar-row">
          <span class="name">${c.icon} ${escapeHtml(c.name)}</span>
          <div class="track"><div class="fill" style="width:${pct}%"></div></div>
          <span class="count">${n}</span>
        </div>`;
    })
    .join("");

  const attention = adminStats?.attention ?? [];

  $("attentionList").innerHTML =
    attention.length === 0
      ? '<div class="empty"><p>All products are well stocked.</p></div>'
      : `<div class="table-wrap"><table class="data-table"><tbody>${attention
          .map(
            (p) => `
          <tr>
            <td><strong>${escapeHtml(p.title)}</strong></td>
            <td>${p.stockQuantity} units</td>
            <td>${stockBadge(p)}</td>
            <td><button class="btn btn-secondary btn-sm" onclick="editProduct('${p.id}')">Restock</button></td>
          </tr>`
          )
          .join("")}</tbody></table></div>`;

  const recent = adminStats?.recentProducts ?? [];
  $("recentTable").innerHTML =
    recent.length === 0
      ? '<tr><td colspan="4" class="empty">No products yet</td></tr>'
      : recent
          .map(
            (p) => `
      <tr>
        <td><strong>${escapeHtml(p.title)}</strong></td>
        <td>${catIcon(p.category)} ${escapeHtml(catName(p.category))}</td>
        <td>${p.stockQuantity}</td>
        <td><button class="btn btn-secondary btn-sm" onclick="editProduct('${p.id}')">Edit</button></td>
      </tr>`
          )
          .join("");

  const recentOrders = [...orders].slice(0, 5);
  const dro = $("dashRecentOrders");
  if (dro) {
    dro.innerHTML =
      recentOrders.length === 0
        ? '<tr><td colspan="5" class="empty">No orders yet</td></tr>'
        : recentOrders
            .map(
              (o) => `
      <tr>
        <td>#${escapeHtml(shortOrderId(o.id))}</td>
        <td>${escapeHtml(o.full_name)}</td>
        <td>${formatMoney(o.total)}</td>
        <td>${orderStatusBadge(o.status)}</td>
        <td><button class="btn btn-secondary btn-sm" onclick="viewOrder('${o.id}')">View</button></td>
      </tr>`
            )
            .join("");
  }

  renderDashboardCharts(stats, os);
}

function renderProductsTable(errorMessage) {
  const items = products;
  const total = productsTotal;
  const pages = Math.max(1, Math.ceil(total / productsPageSize));
  const page = Math.min(Math.max(1, productsPage), pages);
  $("productsTable").innerHTML = errorMessage
    ? `<tr><td colspan="10"><div class="empty">${escapeHtml(errorMessage)}</div></td></tr>`
    : items.length === 0
      ? `<tr><td colspan="10"><div class="empty">No products match your filters</div></td></tr>`
      : items.map((p) => productRow(p)).join("");
  renderPagination("productsPagination", "productsTableMeta", { page, pages, total }, (p) => {
    productsPage = p;
    refreshProductsTable().catch((e) => toast(e.message, true));
  });
  if (!productsTotalExact) {
    const meta = $("productsTableMeta");
    if (meta) meta.textContent = `≈ ${meta.textContent}`;
  }
  const bulk = $("bulkBar");
  if (bulk) bulk.classList.toggle("show", selectedProductIds.size > 0);
  const bc = $("bulkCount");
  if (bc) bc.textContent = `${selectedProductIds.size} selected`;
  document.querySelectorAll(".product-select").forEach((cb) => {
    cb.addEventListener("change", () => {
      if (cb.checked) selectedProductIds.add(cb.dataset.id);
      else selectedProductIds.delete(cb.dataset.id);
      renderProductsTable();
    });
  });
  const all = $("selectAllProducts");
  if (all) {
    all.checked = items.length > 0 && items.every((p) => selectedProductIds.has(p.id));
    all.onchange = () => {
      items.forEach((p) => {
        if (all.checked) selectedProductIds.add(p.id);
        else selectedProductIds.delete(p.id);
      });
      renderProductsTable();
    };
  }
  updateSortHeaders();
}

function renderInventory(errorMessage) {
  const stats = computeStats();
  $("invStats").innerHTML = `
    <div class="stat-card"><div class="label">Total units</div><div class="value">${stats.units.toLocaleString()}</div></div>
    <div class="stat-card warn"><div class="label">Low stock SKUs</div><div class="value">${stats.low}</div></div>
    <div class="stat-card danger"><div class="label">Out of stock SKUs</div><div class="value">${stats.out}</div></div>
  `;

  const pages = Math.max(1, Math.ceil(inventoryTotal / INVENTORY_PAGE_SIZE));
  renderPagination(
    "inventoryPagination",
    "inventoryTableMeta",
    { page: Math.min(inventoryPage, pages), pages, total: inventoryTotal },
    (p) => {
      inventoryPage = p;
      refreshInventory().catch((e) => toast(e.message, true));
    }
  );

  $("inventoryTable").innerHTML = errorMessage
    ? `<tr><td colspan="6"><div class="empty">${escapeHtml(errorMessage)}</div></td></tr>`
    : inventoryRows.length === 0
      ? `<tr><td colspan="6"><div class="empty">No inventory records</div></td></tr>`
      : inventoryRows
          .map(
            (p) => `
    <tr>
      <td>
        <div class="product-cell">
          <img class="product-thumb" src="${escapeHtml(p.image)}" alt="" loading="lazy" />
          <div class="product-meta"><strong>${escapeHtml(p.title)}</strong></div>
        </div>
      </td>
      <td><code style="font-size:0.75rem">${escapeHtml(p.id)}</code></td>
      <td><strong>${p.stockQuantity}</strong> ${escapeHtml(p.unit)}</td>
      <td>
        <div class="stock-control">
          <button type="button" class="btn btn-secondary btn-sm" onclick="adjustStock('${p.id}', -10)">−10</button>
          <input type="number" min="0" value="${p.stockQuantity}" onchange="quickStock('${p.id}', this.value)" />
          <button type="button" class="btn btn-secondary btn-sm" onclick="adjustStock('${p.id}', 10)">+10</button>
          <button type="button" class="btn btn-ghost btn-sm" onclick="quickStock('${p.id}', 0)">Set 0</button>
        </div>
      </td>
      <td>${stockBadge(p)}</td>
      <td><button type="button" class="btn btn-secondary btn-sm" onclick="editProduct('${p.id}')">Edit</button></td>
    </tr>`
          )
          .join("");
}

function countProductsInCategory(catId) {
  let n = 0;
  for (const [raw, count] of Object.entries(adminStats?.categoryCounts ?? {})) {
    if (productMatchesCategory(raw, catId)) n += count;
  }
  return n;
}

function productPreviewForCategory(catId) {
  return adminStats?.categoryPreviews?.[catId];
}

function renderCategoryBannerCards(targetId) {
  const grid = $(targetId);
  if (!grid) return;
  grid.innerHTML = categories
    .filter((c) => c.active !== false)
    .map((c) => {
      const fallback = productPreviewForCategory(c.id);
      const displaySrc = c.image || fallback;
      const productCount = countProductsInCategory(c.id);
      return `
    <article class="banner-card" data-category-id="${c.id}">
      <div class="banner-card-preview" id="banner-preview-${c.id}">
        ${
          displaySrc
            ? `<img src="${escapeHtml(displaySrc)}" alt="" onerror="this.parentElement.innerHTML='<div class=\\'placeholder\\'><span>${c.icon}</span>Image failed to load</div>'" />`
            : `<div class="placeholder"><span>${c.icon}</span>No image — uses first product or empty</div>`
        }
      </div>
      <div class="banner-card-body">
        <h3><span>${c.icon}</span> ${escapeHtml(c.name)}</h3>
        <p class="meta">ID: <code>${c.id}</code> · ${productCount} product${productCount === 1 ? "" : "s"}</p>
        <p class="upload-hint" style="margin-top:0">Upload (→ WebP) or paste URL</p>
        <div class="upload-row">
          <input type="file" id="banner-file-${c.id}" accept="image/jpeg,image/png,image/webp,image/gif" />
          <button type="button" class="btn btn-secondary btn-sm" onclick="uploadBannerFile('${c.id}')">Upload → WebP</button>
        </div>
        <label class="field-label" for="banner-url-${c.id}">Banner image URL</label>
        <input type="url" id="banner-url-${c.id}" value="${escapeHtml(c.image || "")}" placeholder="https://…" oninput="previewCategoryBanner('${c.id}')" />
        <div class="banner-card-actions">
          <button type="button" class="btn btn-primary btn-sm" onclick="saveCategoryBanner('${c.id}')">Save banner</button>
          <button type="button" class="btn btn-ghost btn-sm" onclick="clearCategoryBanner('${c.id}')">Clear (use product)</button>
          ${
            categoriesCanDelete
              ? `<button type="button" class="btn btn-danger btn-sm" onclick="deleteCategory('${c.id}', ${productCount})">Delete category</button>`
              : `<button type="button" class="btn btn-danger btn-sm" disabled title="Run categories-active.sql in Supabase">Delete (setup SQL)</button>`
          }
        </div>
      </div>
    </article>`;
        })
        .join("");
}

function renderCategories() {
  renderCategoryBannerCards("categoryBannerGrid");
  renderCategoryBannerCards("categoryBannerGridLegacy");
}

window.previewCategoryBanner = (id) => {
  const url = resolveUploadUrl(document.getElementById(`banner-url-${id}`)?.value.trim());
  const box = document.getElementById(`banner-preview-${id}`);
  const cat = categories.find((x) => x.id === id);
  if (!box || !cat) return;
  const fallback = productPreviewForCategory(id);
  const src = url || fallback;
  if (src) {
    box.innerHTML = `<img src="${escapeHtml(src)}" alt="" onerror="console.error('[admin] banner load failed:', '${escapeHtml(src)}')" />`;
  } else {
    box.innerHTML = `<div class="placeholder"><span>${cat.icon}</span>Preview</div>`;
  }
};

async function uploadImageFile(file, { folder = "products", urlInputId, previewFn }) {
  if (!file) {
    toast("Choose an image file first", true);
    return null;
  }
  const fd = new FormData();
  fd.append("image", file);
  fd.append("folder", folder);
  setLoading(true);
  try {
    const res = await fetch("/api/upload/image", { method: "POST", body: fd });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || res.statusText);
    if (urlInputId) {
      const el = document.getElementById(urlInputId);
      if (el) el.value = data.url;
    }
    if (previewFn) previewFn();
    toast(
      data.storageNote
        ? `WebP saved (${data.storage}) — ${data.storageNote}`
        : `Image converted to WebP (${data.storage})`
    );
    return data.url;
  } catch (e) {
    toast(e.message, true);
    return null;
  } finally {
    setLoading(false);
  }
}

async function uploadVideoFile(file, { folder = "kitchen", urlInputId, previewFn }) {
  if (!file) {
    toast("Choose an MP4/WebM file first", true);
    return null;
  }
  const fd = new FormData();
  fd.append("video", file);
  fd.append("folder", folder);
  setLoading(true);
  try {
    const res = await fetch("/api/upload/video", { method: "POST", body: fd });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || res.statusText);
    if (urlInputId) {
      const el = document.getElementById(urlInputId);
      if (el) el.value = data.url;
    }
    if (previewFn) previewFn();
    toast(`Video uploaded (${data.storage}) — autoplays on phones`);
    return data.url;
  } catch (e) {
    toast(e.message, true);
    return null;
  } finally {
    setLoading(false);
  }
}

async function uploadKitchenMediaFile(file, n) {
  if (!file) {
    toast("Choose a file first", true);
    return null;
  }
  if (file.type.startsWith("video/")) {
    return uploadVideoFile(file, {
      folder: "kitchen",
      urlInputId: `kitchenCollageUrl${n}`,
      previewFn: () => updateKitchenCollagePreview(n),
    });
  }
  return uploadImageFile(file, {
    folder: "kitchen",
    urlInputId: `kitchenCollageUrl${n}`,
    previewFn: () => updateKitchenCollagePreview(n),
  });
}

window.uploadBannerFile = async (id) => {
  const input = document.getElementById(`banner-file-${id}`);
  const file = input?.files?.[0];
  const url = await uploadImageFile(file, {
    folder: "categories",
    urlInputId: `banner-url-${id}`,
    previewFn: () => previewCategoryBanner(id),
  });
  if (url && categoriesTableReady) {
    await categoriesApi(`/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ image: url }),
    });
    toast("Banner uploaded and saved");
    await loadCategories();
    renderCategories();
  } else if (url) {
    toast("WebP uploaded — click Save banner after categories table is set up", true);
  }
  if (input) input.value = "";
};

async function categoriesApi(path, opts = {}) {
  const res = await fetch(CATEGORIES_API + path, {
    headers: { "Content-Type": "application/json" },
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

window.saveCategoryBanner = async (id) => {
  if (!categoriesTableReady) {
    toast("Run categories.sql in Supabase first (see banner at top)", true);
    return;
  }
  const url = document.getElementById(`banner-url-${id}`)?.value.trim() ?? "";
  setLoading(true);
  try {
    await categoriesApi(`/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ image: url }),
    });
    toast("Category banner saved — refresh the shop to see it");
    await loadCategories();
    renderCategories();
  } catch (e) {
    toast(e.message, true);
  } finally {
    setLoading(false);
  }
};

window.deleteCategory = (id, productCount) => {
  if (!categoriesCanDelete) {
    toast("Run server/supabase/categories-active.sql in Supabase SQL Editor first", true);
    return;
  }
  const cat = categories.find((c) => c.id === id);
  const name = cat?.name ?? id;
  const msg =
    productCount > 0
      ? `Delete "${name}"? It will be hidden from the shop. ${productCount} product(s) will keep this category until you change them.`
      : `Delete "${name}"? It will be removed from the shop.`;
  confirmDialog("Delete category", msg, async () => {
    closeConfirm();
    setLoading(true);
    try {
      const result = await categoriesApi(`/${id}`, { method: "DELETE" });
      toast(result.message || "Category deleted");
      await loadCategories();
      renderAll();
    } catch (e) {
      toast(e.message, true);
    } finally {
      setLoading(false);
    }
  });
};

window.clearCategoryBanner = async (id) => {
  setLoading(true);
  try {
    await categoriesApi(`/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ image: "" }),
    });
    toast("Banner cleared — using product preview on shop");
    await loadCategories();
    renderCategories();
  } catch (e) {
    toast(e.message, true);
  } finally {
    setLoading(false);
  }
};

function heroPlacementOf(id = "") {
  if (String(id).startsWith("export-")) return "exports";
  if (String(id).startsWith("kitchen-")) return "kitchen";
  if (String(id).startsWith("cosmetics-")) return "cosmetics";
  if (String(id).startsWith("pharmacy-")) return "pharmacy";
  if (String(id).startsWith("onboarding-")) return "onboarding";
  return "home";
}

function heroPlacementLabel(placement) {
  if (placement === "exports") return "Exports";
  if (placement === "kitchen") return "Kitchen";
  if (placement === "cosmetics") return "Cosmetics";
  if (placement === "pharmacy") return "Pharmacy";
  if (placement === "onboarding") return "Onboarding";
  return "Homepage";
}

function heroPlacementPreviewPath(placement) {
  if (placement === "exports") return "/exports";
  if (placement === "kitchen") return "/kitchen";
  if (placement === "cosmetics") return "/cosmetics";
  if (placement === "pharmacy") return "/pharmacy";
  return "/";
}

function heroSlideCardHtml(s) {
  const placement = heroPlacementLabel(heroPlacementOf(s.id));
  return `
        <article class="banner-card">
          <div class="banner-card-preview">
            <img src="${escapeHtml(resolveUploadUrl(s.image))}" alt="" onerror="this.style.opacity=0.35" />
          </div>
          <div class="banner-card-body">
            <h3>${escapeHtml(s.title)}</h3>
            <p class="meta"><span class="badge badge-prime">${placement}</span> · Order ${s.sortOrder ?? 0} · <code>${escapeHtml(s.id)}</code>${s.active === false ? " · <span class=badge badge-out>Inactive</span>" : ""}</p>
            <p style="font-size:0.8rem;color:var(--muted);margin:0.35rem 0 0">${escapeHtml(s.badge || "")}</p>
            <p style="font-size:0.8rem;margin:0.25rem 0 0.75rem;line-height:1.4">${escapeHtml((s.subtitle || "").slice(0, 80))}${(s.subtitle || "").length > 80 ? "…" : ""}</p>
            <div class="banner-card-actions">
              <button type="button" class="btn btn-primary btn-sm" onclick="editHeroSlide('${s.id}')">Edit</button>
              <button type="button" class="btn btn-danger btn-sm" onclick="deleteHeroSlide('${s.id}')">Remove</button>
            </div>
          </div>
        </article>`;
}

function renderHeroSlides() {
  const sorted = [...heroSlides].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  const active = sorted.filter((s) => s.active !== false);
  const inactive = sorted.filter((s) => s.active === false);
  const homeActive = active.filter((s) => heroPlacementOf(s.id) === "home");
  const exportActive = active.filter((s) => heroPlacementOf(s.id) === "exports");
  const kitchenActive = active.filter((s) => heroPlacementOf(s.id) === "kitchen");
  const cosmeticsActive = active.filter((s) => heroPlacementOf(s.id) === "cosmetics");
  const pharmacyActive = active.filter((s) => heroPlacementOf(s.id) === "pharmacy");
  const onboardingActive = active.filter((s) => heroPlacementOf(s.id) === "onboarding");
  $("heroSlideGrid").innerHTML = homeActive.map(heroSlideCardHtml).join("") || '<div class="empty" style="padding:2rem">No active homepage slides</div>';
  $("exportHeroSlideGrid").innerHTML = exportActive.map(heroSlideCardHtml).join("") || '<div class="empty" style="padding:2rem">No active export slides</div>';
  const kitchenGrid = $("kitchenHeroSlideGrid");
  if (kitchenGrid) {
    kitchenGrid.innerHTML = kitchenActive.map(heroSlideCardHtml).join("") || '<div class="empty" style="padding:2rem">No active kitchen slides — Add slide → Kitchen Ware</div>';
  }
  const cosmeticsGrid = $("cosmeticsHeroSlideGrid");
  if (cosmeticsGrid) {
    cosmeticsGrid.innerHTML =
      cosmeticsActive.map(heroSlideCardHtml).join("") ||
      '<div class="empty" style="padding:2rem">No cosmetics slides — the website shows its built-in banners. Add slide → Cosmetics shop</div>';
  }
  const pharmacyGrid = $("pharmacyHeroSlideGrid");
  if (pharmacyGrid) {
    pharmacyGrid.innerHTML =
      pharmacyActive.map(heroSlideCardHtml).join("") ||
      '<div class="empty" style="padding:2rem">No pharmacy slides — Add slide → Pharmacy</div>';
  }
  const onboardingGrid = $("onboardingHeroSlideGrid");
  if (onboardingGrid) {
    onboardingGrid.innerHTML =
      onboardingActive.map(heroSlideCardHtml).join("") ||
      '<div class="empty" style="padding:2rem">No onboarding slides — Add slide → App onboarding</div>';
  }
  const inSec = $("heroInactiveSection");
  const inGrid = $("heroInactiveGrid");
  if (showInactiveHero && inactive.length) {
    if (inSec) inSec.style.display = "";
    if (inGrid) inGrid.innerHTML = inactive.map(heroSlideCardHtml).join("");
  } else if (inSec) {
    inSec.style.display = "none";
  }
}

async function heroApi(path, opts = {}) {
  const res = await fetch(HERO_API + path, {
    headers: { "Content-Type": "application/json" },
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

async function loadHeroSlides() {
  const data = await heroApi("?admin=true");
  heroSlides = data.slides || [];
}

const KITCHEN_API = "/api/kitchen";
const KITCHEN_SLOT_LABELS = [
  "1 · Large left (image or YouTube)",
  "2 · Middle · top",
  "3 · Middle · bottom",
  "4 · Right 2×2 · top left",
  "5 · Right 2×2 · top right",
  "6 · Right 2×2 · bottom left",
  "7 · Right 2×2 · bottom right",
];
const KITCHEN_SLOT_COUNT = 7;

let kitchenCollage = null;

async function kitchenApi(path = "/collage", opts = {}) {
  const res = await fetch(KITCHEN_API + path, {
    headers: { "Content-Type": "application/json" },
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data.hint ? `${data.error} — ${data.hint}` : data.error || res.statusText;
    throw new Error(msg);
  }
  return data;
}

function youtubeIdFromUrl(url) {
  try {
    const u = new URL(String(url || "").trim());
    const host = u.hostname.replace(/^www\./, "");
    if (host === "youtu.be") return u.pathname.split("/").filter(Boolean)[0] || "";
    if (host.includes("youtube.com")) {
      if (u.pathname.startsWith("/shorts/")) return u.pathname.split("/")[2] || "";
      if (u.pathname.startsWith("/embed/")) return u.pathname.split("/")[2] || "";
      return u.searchParams.get("v") || "";
    }
  } catch {
    return "";
  }
  return "";
}

function kitchenCollageSlotHtml(index, img = {}) {
  const n = index + 1;
  const isHero = index === 0;
  const yt = youtubeIdFromUrl(img.url || "");
  const startVal =
    img.startSeconds != null && img.startSeconds !== ""
      ? String(img.startSeconds)
      : "";
  const preview = yt
    ? `<img src="https://img.youtube.com/vi/${escapeHtml(yt)}/hqdefault.jpg" alt="" />`
    : img.url
      ? `<img src="${escapeHtml(img.url)}" alt="" />`
      : `<div class="placeholder">No media</div>`;
  const startField = `
      <label class="field" id="kitchenCollageStartWrap${n}" style="${
        yt || isHero ? "" : "display:none"
      }">
        <span>Video starts at (seconds)</span>
        <input type="number" min="0" step="1" id="kitchenCollageStart${n}" value="${escapeHtml(
          startVal
        )}" placeholder="0" />
        <span class="panel-desc" style="margin:0.35rem 0 0;display:block">
          Optional. e.g. 45 starts at 0:45. You can also put <code>?t=45</code> or <code>?t=1m30s</code> in the YouTube URL.
        </span>
      </label>`;
  return `
    <div class="kitchen-collage-admin-slot panel" style="padding:1rem;margin:0">
      <strong style="display:block;margin-bottom:0.65rem">${KITCHEN_SLOT_LABELS[index]}</strong>
      <div class="banner-preview" id="kitchenCollagePreview${n}" style="aspect-ratio:4/3;margin-bottom:0.65rem">
        ${preview}
      </div>
      <label class="field">
        <span>${isHero ? "Image or YouTube URL" : "Image URL"}</span>
        <input type="text" id="kitchenCollageUrl${n}" value="${escapeHtml(img.url || "")}" required placeholder="${
          isHero ? "https://www.youtube.com/shorts/…" : "https://…"
        }" />
      </label>
      ${
        isHero
          ? `<p class="panel-desc" style="margin:0 0 0.65rem"><strong>Phone autoplay:</strong> Upload an <strong>MP4</strong> (muted autoplay works on iPhone). YouTube links often stay paused on mobile until a tap — use MP4 for the hero when you need reliable autoplay.</p>`
          : ""
      }
      ${startField}
      <div class="field-row" style="display:flex;gap:0.5rem;align-items:center;margin-bottom:0.65rem">
        <input type="file" id="kitchenCollageFile${n}" accept="${
          isHero ? "image/*,video/mp4,video/webm,video/quicktime" : "image/*"
        }" />
        <button type="button" class="btn btn-secondary btn-sm" data-kitchen-upload="${n}">Upload</button>
      </div>
      <label class="field">
        <span>Alt text</span>
        <input type="text" id="kitchenCollageAlt${n}" value="${escapeHtml(img.alt || "")}" placeholder="Describe the photo or video" />
      </label>
      <label class="field" style="margin-bottom:0">
        <span>Link (optional${isHero ? "; ignored for video" : ""})</span>
        <input type="text" id="kitchenCollageHref${n}" value="${escapeHtml(img.href || "")}" placeholder="/kitchen/aisle/cookware" />
      </label>
    </div>
  `;
}

function updateKitchenCollagePreview(n) {
  const url = $(`kitchenCollageUrl${n}`)?.value?.trim() || "";
  const box = $(`kitchenCollagePreview${n}`);
  if (!box) return;
  const yt = youtubeIdFromUrl(url);
  const startWrap = $(`kitchenCollageStartWrap${n}`);
  if (startWrap) {
    startWrap.style.display = yt || /\.(mp4|webm|mov)(\?|#|$)/i.test(url) || Number(n) === 1 ? "" : "none";
  }
  if (yt) {
    box.innerHTML = `<img src="https://img.youtube.com/vi/${escapeHtml(yt)}/hqdefault.jpg" alt="" />`;
    return;
  }
  if (/\.(mp4|webm|mov)(\?|#|$)/i.test(url)) {
    box.innerHTML = `<video src="${escapeHtml(url)}" muted playsinline style="width:100%;height:100%;object-fit:cover"></video>`;
    return;
  }
  box.innerHTML = url
    ? `<img src="${escapeHtml(url)}" alt="" />`
    : `<div class="placeholder">No media</div>`;
}

function renderKitchenCollageForm(collage) {
  kitchenCollage = collage;
  if (!$("kitchenCollageForm")) return;
  $("kitchenCollageTitle").value = collage.introTitle || "";
  $("kitchenCollageBody").value = collage.introBody || "";
  $("kitchenCollageActive").checked = collage.active !== false;
  const images = collage.images || [];
  $("kitchenCollageSlots").innerHTML = Array.from({ length: KITCHEN_SLOT_COUNT }, (_, i) => i)
    .map((i) => kitchenCollageSlotHtml(i, images[i] || {}))
    .join("");
  $("kitchenCollageSlots").querySelectorAll("[data-kitchen-upload]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const n = btn.getAttribute("data-kitchen-upload");
      const file = $(`kitchenCollageFile${n}`)?.files?.[0];
      await uploadKitchenMediaFile(file, n);
      if ($(`kitchenCollageFile${n}`)) $(`kitchenCollageFile${n}`).value = "";
    });
  });
  for (let n = 1; n <= KITCHEN_SLOT_COUNT; n += 1) {
    $(`kitchenCollageUrl${n}`)?.addEventListener("input", () => updateKitchenCollagePreview(n));
  }
  const hint = $("kitchenCollageHint");
  if (hint) {
    const source = collage.source;
    const saved = collage.updatedAt
      ? `Last saved: ${new Date(collage.updatedAt).toLocaleString()}`
      : "Not saved yet";
    if (source === "local") {
      hint.textContent = `${saved} · Stored on this server disk only — will reset on Railway redeploy. Prefer Storage/table persistence.`;
    } else if (source === "storage") {
      hint.textContent = `${saved} · Saved in Supabase Storage (survives deploys). Optional: run kitchen-collage.sql for the SQL table.`;
    } else if (source === "defaults") {
      hint.textContent =
        "Showing defaults. Upload images and click Save collage — they will persist in Supabase Storage across deploys.";
    } else if (collage.updatedAt) {
      hint.textContent = saved;
    } else {
      hint.textContent =
        "Showing defaults until you save (or until kitchen_collage table is created).";
    }
  }
}

async function loadKitchenCollage() {
  const data = await kitchenApi("/collage?admin=true");
  renderKitchenCollageForm(data.collage || { images: [] });
}

function readKitchenCollageForm() {
  return {
    introTitle: $("kitchenCollageTitle").value.trim(),
    introBody: $("kitchenCollageBody").value.trim(),
    active: $("kitchenCollageActive").checked,
    images: Array.from({ length: KITCHEN_SLOT_COUNT }, (_, i) => i + 1).map((n) => {
      const url = $(`kitchenCollageUrl${n}`).value.trim();
      const startRaw = $(`kitchenCollageStart${n}`)?.value?.trim() ?? "";
      const img = {
        url,
        alt: $(`kitchenCollageAlt${n}`).value.trim(),
        href: $(`kitchenCollageHref${n}`).value.trim(),
      };
      if (startRaw !== "" && (youtubeIdFromUrl(url) || /\.(mp4|webm|mov)(\?|#|$)/i.test(url))) {
        const startSeconds = Math.max(0, Math.floor(Number(startRaw) || 0));
        img.startSeconds = startSeconds;
      }
      return img;
    }),
  };
}

async function saveKitchenCollage() {
  const body = readKitchenCollageForm();
  setLoading(true);
  try {
    const data = await kitchenApi("/collage", {
      method: "PUT",
      body: JSON.stringify(body),
    });
    renderKitchenCollageForm(data.collage);
    const src = data.collage?.source;
    const localNote =
      src === "local"
        ? " (disk only — will reset on deploy)"
        : src === "storage"
          ? " (Supabase Storage — survives deploys)"
          : src === "supabase"
            ? " — refresh /kitchen"
            : " — refresh /kitchen";
    toast(`Kitchen collage saved${localNote}`);
  } catch (err) {
    toast(err.message, true);
  } finally {
    setLoading(false);
  }
}

async function resetKitchenCollageDefaults() {
  setLoading(true);
  try {
    const data = await kitchenApi("/collage/reset", { method: "POST", body: "{}" });
    renderKitchenCollageForm(data.collage);
    toast("Kitchen collage reset to defaults");
  } catch (err) {
    toast(err.message, true);
  } finally {
    setLoading(false);
  }
}

function openHeroDrawer(mode = "add") {
  $("overlay").classList.add("open");
  $("heroDrawer").classList.add("open");
  document.body.style.overflow = "hidden";
  if (mode === "add") resetHeroForm();
}

function closeHeroDrawer() {
  $("heroDrawer").classList.remove("open");
  if (
    !$("drawer").classList.contains("open") &&
    !$("supplierDrawer").classList.contains("open") &&
    !$("packagingDrawer")?.classList.contains("open") &&
    !$("notificationDrawer")?.classList.contains("open") &&
    !$("orderDrawer").classList.contains("open")
  ) {
    $("overlay").classList.remove("open");
    document.body.style.overflow = "";
  }
}

async function loadNotifications() {
  const res = await fetch(`${NOTIFICATIONS_API}?admin=true`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Failed to load notifications");
  appNotifications = data.notifications || [];
  renderNotifications();
  updatePageHeader();
  const badge = $("navNotificationsBadge");
  if (badge) {
    const active = appNotifications.filter((n) => n.active).length;
    badge.textContent = String(active);
    badge.style.display = active ? "" : "none";
  }
}

function renderNotifications() {
  const el = $("notificationsList");
  const empty = $("notificationsEmpty");
  if (!el) return;
  const showInactive = $("showInactiveNotifications")?.checked;
  const list = showInactive
    ? appNotifications
    : appNotifications.filter((n) => n.active !== false);

  if (!list.length) {
    el.innerHTML = "";
    if (empty) empty.style.display = "";
    return;
  }
  if (empty) empty.style.display = "none";

  el.innerHTML = list
    .map((n) => {
      const when = n.createdAt
        ? new Date(n.createdAt).toLocaleString("en-GB", {
            day: "numeric",
            month: "short",
            year: "numeric",
            hour: "2-digit",
            minute: "2-digit",
          })
        : "—";
      const audience =
        n.audience === "fresh"
          ? "Fresh"
          : n.audience === "kitchen"
            ? "Kitchen"
            : "Everyone";
      return `
      <article class="resource-card" style="${n.active === false ? "opacity:0.55" : ""}">
        <div class="resource-card-body">
          <div style="display:flex;justify-content:space-between;gap:0.75rem;align-items:flex-start">
            <div>
              <h3 style="margin:0 0 0.35rem">${escapeHtml(n.title)}</h3>
              <p style="margin:0;color:var(--muted);font-size:0.92rem">${escapeHtml(n.body)}</p>
            </div>
            <span class="status-pill" style="flex-shrink:0">${n.active === false ? "Inactive" : "Live"}</span>
          </div>
          <p style="margin:0.75rem 0 0;font-size:0.8rem;color:var(--muted)">
            ${escapeHtml(audience)} · ${escapeHtml(when)}
            ${n.href ? ` · <code>${escapeHtml(n.href)}</code>` : ""}
          </p>
          <div style="display:flex;gap:0.5rem;margin-top:0.85rem;flex-wrap:wrap">
            <button type="button" class="btn btn-secondary btn-sm" data-edit-notification="${escapeHtml(n.id)}">Edit</button>
            ${
              n.active !== false
                ? `<button type="button" class="btn btn-ghost btn-sm" data-deactivate-notification="${escapeHtml(n.id)}">Deactivate</button>`
                : `<button type="button" class="btn btn-ghost btn-sm" data-activate-notification="${escapeHtml(n.id)}">Reactivate</button>`
            }
          </div>
        </div>
      </article>`;
    })
    .join("");

  el.querySelectorAll("[data-edit-notification]").forEach((btn) => {
    btn.addEventListener("click", () => editNotification(btn.dataset.editNotification));
  });
  el.querySelectorAll("[data-deactivate-notification]").forEach((btn) => {
    btn.addEventListener("click", () => deactivateNotification(btn.dataset.deactivateNotification));
  });
  el.querySelectorAll("[data-activate-notification]").forEach((btn) => {
    btn.addEventListener("click", () => activateNotification(btn.dataset.activateNotification));
  });
}

function openNotificationDrawer(mode = "add") {
  $("overlay").classList.add("open");
  $("notificationDrawer").classList.add("open");
  document.body.style.overflow = "hidden";
  if (mode === "add") resetNotificationForm();
}

function closeNotificationDrawer() {
  $("notificationDrawer")?.classList.remove("open");
  if (
    !$("drawer").classList.contains("open") &&
    !$("supplierDrawer").classList.contains("open") &&
    !$("packagingDrawer")?.classList.contains("open") &&
    !$("heroDrawer").classList.contains("open") &&
    !$("orderDrawer").classList.contains("open")
  ) {
    $("overlay").classList.remove("open");
    document.body.style.overflow = "";
  }
}

function resetNotificationForm() {
  editingNotificationId = null;
  $("notificationForm")?.reset();
  if ($("notificationDrawerTitle")) $("notificationDrawerTitle").textContent = "Send notification";
  if ($("notificationDrawerSubtitle")) {
    $("notificationDrawerSubtitle").textContent = "Appears in the One Source app inbox";
  }
  if ($("notificationId")) $("notificationId").value = "";
  if ($("notificationAudience")) $("notificationAudience").value = "all";
  if ($("notificationActive")) $("notificationActive").checked = true;
  if ($("notificationSubmitBtn")) $("notificationSubmitBtn").textContent = "Send to app";
  if ($("deactivateNotificationBtn")) $("deactivateNotificationBtn").style.display = "none";
}

function editNotification(id) {
  const n = appNotifications.find((x) => x.id === id);
  if (!n) return;
  editingNotificationId = id;
  $("notificationId").value = id;
  $("notificationTitle").value = n.title || "";
  $("notificationBody").value = n.body || "";
  $("notificationHref").value = n.href || "";
  $("notificationAudience").value = n.audience || "all";
  $("notificationActive").checked = n.active !== false;
  $("notificationDrawerTitle").textContent = "Edit notification";
  $("notificationDrawerSubtitle").textContent = "Update message shown in the app";
  $("notificationSubmitBtn").textContent = "Save changes";
  $("deactivateNotificationBtn").style.display = n.active !== false ? "" : "none";
  openNotificationDrawer("edit");
}

async function deactivateNotification(id) {
  try {
    setLoading(true);
    const res = await fetch(`${NOTIFICATIONS_API}/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Failed to deactivate");
    toast("Notification deactivated");
    await loadNotifications();
  } catch (e) {
    toast(e.message, true);
  } finally {
    setLoading(false);
  }
}

async function activateNotification(id) {
  try {
    setLoading(true);
    const res = await fetch(`${NOTIFICATIONS_API}/${encodeURIComponent(id)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ active: true }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Failed to reactivate");
    toast("Notification reactivated");
    await loadNotifications();
  } catch (e) {
    toast(e.message, true);
  } finally {
    setLoading(false);
  }
}

function resetHeroForm() {
  editingHeroId = null;
  $("heroForm").reset();
  $("heroDrawerTitle").textContent = "Add hero slide";
  $("heroDrawerSubtitle").textContent = "Shown on the homepage carousel";
  $("heroEditId").value = "";
  $("heroId").disabled = false;
  $("heroPlacement").disabled = false;
  $("heroPlacement").value = "home";
  $("heroSortOrder").value = heroSlides.filter(
    (s) => s.active !== false && heroPlacementOf(s.id) === "home"
  ).length;
  $("heroActive").checked = true;
  $("heroCta").value = "Shop now";
  $("heroCtaHref").value = "/categories";
  $("deleteHeroBtn").style.display = "none";
  $("heroSubmitBtn").textContent = "Save slide";
  $("heroPreview").classList.remove("visible");
}

function updateHeroPreview() {
  const url = resolveUploadUrl($("heroImage").value.trim());
  const img = $("heroPreview");
  if (url) {
    img.src = url;
    img.classList.add("visible");
  } else {
    img.classList.remove("visible");
  }
}

window.editHeroSlide = (id) => {
  const s = heroSlides.find((x) => x.id === id);
  if (!s) return;
  editingHeroId = id;
  $("heroDrawerTitle").textContent = "Edit hero slide";
  $("heroDrawerSubtitle").textContent = `Slide ${id}`;
  $("heroEditId").value = id;
  $("heroPlacement").value = heroPlacementOf(id);
  $("heroPlacement").disabled = true;
  $("heroId").value = id;
  $("heroId").disabled = true;
  $("heroSortOrder").value = s.sortOrder ?? 0;
  $("heroImage").value = s.image || "";
  $("heroBadge").value = s.badge || "";
  $("heroTitle").value = s.title || "";
  $("heroSubtitle").value = s.subtitle || "";
  $("heroCta").value = s.cta || "Shop now";
  $("heroCtaHref").value = s.ctaHref || "/categories";
  $("heroCta2").value = s.cta2 || "";
  $("heroCta2Href").value = s.cta2Href || "";
  $("heroActive").checked = s.active !== false;
  $("deleteHeroBtn").style.display = "inline-flex";
  $("heroSubmitBtn").textContent = "Save changes";
  updateHeroPreview();
  openHeroDrawer("edit");
};

window.deleteHeroSlide = (id) => {
  const s = heroSlides.find((x) => x.id === id);
  const placement = heroPlacementLabel(heroPlacementOf(id)).toLowerCase();
  confirmDialog(
    "Remove hero slide",
    `Remove "${s?.title || id}" from the ${placement} carousel?`,
    async () => {
      closeConfirm();
      setLoading(true);
      try {
        await heroApi(`/${id}`, { method: "DELETE" });
        toast("Hero slide removed");
        await loadHeroSlides();
        renderHeroSlides();
      } catch (e) {
        toast(e.message, true);
      } finally {
        setLoading(false);
      }
    }
  );
};

let suppliersTableReady = true;

async function suppliersApi(path, opts = {}) {
  const res = await fetch(SUPPLIERS_API + path, {
    headers: { "Content-Type": "application/json" },
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

async function loadSuppliers() {
  try {
    const data = await suppliersApi("?admin=true");
    suppliers = data.suppliers || [];
    suppliersTableReady = true;
    populateSupplierSelects();
  } catch {
    suppliers = [];
    suppliersTableReady = false;
    populateSupplierSelects();
  }
}

function populateSupplierSelects() {
  const approved = suppliers.filter((s) => s.status === "approved");
  const productOpts = [
    '<option value="">One Source (platform)</option>',
    ...approved.map(
      (s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.businessName)}</option>`
    ),
  ];
  const filterOpts = [
    '<option value="">All suppliers</option>',
    '<option value="platform">Platform only</option>',
    ...suppliers.map(
      (s) =>
        `<option value="${escapeHtml(s.id)}">${escapeHtml(s.businessName)} (${SUPPLIER_STATUS_LABELS[s.status] ?? s.status})</option>`
    ),
  ];
  const productEl = $("supplierId");
  if (productEl) productEl.innerHTML = productOpts.join("");
  const filterEl = $("filterSupplier");
  if (filterEl) {
    const prev = filterEl.value;
    filterEl.innerHTML = filterOpts.join("");
    if (prev) filterEl.value = prev;
  }
}

function openSupplierDrawer(mode = "add") {
  $("overlay").classList.add("open");
  $("supplierDrawer").classList.add("open");
  document.body.style.overflow = "hidden";
  if (mode === "add") resetSupplierForm();
}

function closeSupplierDrawer() {
  $("supplierDrawer").classList.remove("open");
  if (
    !$("drawer").classList.contains("open") &&
    !$("heroDrawer").classList.contains("open") &&
    !$("orderDrawer").classList.contains("open") &&
    !$("packagingDrawer")?.classList.contains("open")
  ) {
    $("overlay").classList.remove("open");
    document.body.style.overflow = "";
  }
}

function resetSupplierForm() {
  editingSupplierId = null;
  $("supplierForm")?.reset();
  $("supplierDrawerTitle").textContent = "Add supplier";
  $("supplierDrawerSubtitle").textContent = "New seller application or manual onboarding";
  $("supplierEditId").value = "";
  $("supplierStatus").value = "pending";
  $("supplierCommission").value = 15;
  $("deleteSupplierBtn").style.display = "none";
  $("supplierSubmitBtn").textContent = "Save supplier";
  $("supplierLogoPreview")?.classList.remove("visible");
}

function updateSupplierLogoPreview() {
  const url = resolveUploadUrl($("supplierLogo")?.value.trim());
  const img = $("supplierLogoPreview");
  if (!img) return;
  if (url) {
    img.src = url;
    img.classList.add("visible");
  } else {
    img.classList.remove("visible");
  }
}

window.editSupplier = (id) => {
  const s = suppliers.find((x) => x.id === id);
  if (!s) return;
  editingSupplierId = id;
  $("supplierDrawerTitle").textContent = "Edit supplier";
  $("supplierDrawerSubtitle").textContent = `${s.businessName} · ${s.productCount ?? 0} products`;
  $("supplierEditId").value = id;
  $("supplierBusinessName").value = s.businessName;
  $("supplierContactName").value = s.contactName || "";
  $("supplierEmail").value = s.email;
  $("supplierPhone").value = s.phone || "";
  $("supplierLocation").value = s.location || "";
  $("supplierDescription").value = s.description || "";
  $("supplierStatus").value = s.status;
  $("supplierCommission").value = s.commissionRate;
  $("supplierNotes").value = s.notes || "";
  $("supplierLogo").value = s.logo || "";
  $("deleteSupplierBtn").style.display = "inline-flex";
  $("supplierSubmitBtn").textContent = "Save changes";
  updateSupplierLogoPreview();
  openSupplierDrawer("edit");
};

window.setSupplierStatus = async (id, status) => {
  setLoading(true);
  try {
    await suppliersApi(`/${encodeURIComponent(id)}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    });
    toast(`Supplier ${SUPPLIER_STATUS_LABELS[status] ?? status}`);
    await loadSuppliers();
    renderSuppliers();
    updateNavBadges();
  } catch (e) {
    toast(e.message, true);
  } finally {
    setLoading(false);
  }
};

function renderAnalytics() {
  const os = computeOrderStats();
  const stats = computeStats();
  const aov = orders.filter((o) => o.status !== "cancelled").length
    ? Math.round(os.revenue / orders.filter((o) => o.status !== "cancelled").length)
    : 0;
  const el = $("analyticsKpis");
  if (el) {
    el.innerHTML = [
      renderKpiCard({ icon: "💰", iconClass: "green", label: "Total revenue", value: formatMoney(os.revenue), sub: "Excludes cancelled" }),
      renderKpiCard({ icon: "📦", iconClass: "blue", label: "Orders", value: os.total, sub: `${os.active} in progress` }),
      renderKpiCard({ icon: "✅", iconClass: "teal", label: "Delivered", value: os.delivered, sub: "Completed orders" }),
      renderKpiCard({ icon: "📈", iconClass: "amber", label: "AOV", value: aov ? formatMoney(aov) : "—", sub: "Average order value" }),
      renderKpiCard({ icon: "🛍️", iconClass: "purple", label: "SKUs", value: displayedProductCount().toLocaleString(), sub: `${stats.live} in stock` }),
      renderKpiCard({ icon: "🏪", iconClass: "green", label: "Sellers", value: suppliers.filter((s) => s.status === "approved").length, sub: "Approved suppliers" }),
    ].join("");
  }
  renderDashboardCharts(stats, os);

  const statusCounts = {};
  for (const s of Object.keys(ORDER_STATUS_LABELS)) statusCounts[s] = 0;
  orders.forEach((o) => {
    statusCounts[o.status] = (statusCounts[o.status] ?? 0) + 1;
  });
  const maxO = Math.max(1, ...Object.values(statusCounts));
  $("ordersStatusChart").innerHTML = Object.entries(ORDER_STATUS_LABELS)
    .map(([id, label]) => {
      const n = statusCounts[id] || 0;
      return `<div class="bar-row"><span class="name">${escapeHtml(label)}</span><div class="track"><div class="fill" style="width:${(n / maxO) * 100}%"></div></div><span class="count">${n}</span></div>`;
    })
    .join("");

  const byCat = {};
  categories.forEach((c) => (byCat[c.id] = 0));
  Object.assign(byCat, categoryCounts());
  const maxC = Math.max(1, ...Object.values(byCat));
  $("analyticsCategoryChart").innerHTML = categories
    .map((c) => {
      const n = byCat[c.id] || 0;
      return `<div class="bar-row"><span class="name">${c.icon} ${escapeHtml(c.name)}</span><div class="track"><div class="fill" style="width:${(n / maxC) * 100}%"></div></div><span class="count">${n}</span></div>`;
    })
    .join("");

  const sales = new Map();
  for (const o of orders) {
    if (o.status === "cancelled") continue;
    for (const item of o.order_items || []) {
      const key = item.product_id;
      const prev = sales.get(key) || { title: item.product_title, qty: 0, rev: 0 };
      prev.qty += Number(item.quantity);
      prev.rev += Number(item.line_total);
      sales.set(key, prev);
    }
  }
  const top = [...sales.values()].sort((a, b) => b.rev - a.rev).slice(0, 10);
  $("topSellersTable").innerHTML =
    top.length === 0
      ? '<tr><td colspan="3" class="empty">No sales data yet</td></tr>'
      : top
          .map(
            (r) => `<tr><td>${escapeHtml(r.title)}</td><td>${r.qty}</td><td>${formatMoney(r.rev)}</td></tr>`
          )
          .join("");
}

function renderCatalog() {
  const tbody = $("catalogTable");
  if (!tbody) return;
  tbody.innerHTML = categories
    .filter((c) => c.active !== false)
    .map((c) => {
      const n = countProductsInCategory(c.id);
      const hasBanner = Boolean(c.image?.trim());
      return `
      <tr>
        <td><span>${c.icon}</span> <strong>${escapeHtml(c.name)}</strong><br><code style="font-size:0.7rem">${c.id}</code></td>
        <td>${n}</td>
        <td>${n > 0 ? '<span class="badge badge-ok">Visible</span>' : '<span class="badge badge-out">Empty</span>'}</td>
        <td>${hasBanner ? '<span class="badge badge-ok">Set</span>' : '<span class="badge badge-low">Product fallback</span>'}</td>
        <td class="cat-actions">
          <button type="button" class="btn btn-secondary btn-sm" onclick="filterByCategory('${c.id}')">Products</button>
          <a href="${SHOP}/category/${c.id}" target="_blank" rel="noopener" class="btn btn-ghost btn-sm">Shop</a>
          <button type="button" class="btn btn-ghost btn-sm" onclick="openCatalogBanners('${c.id}')">Banner</button>
        </td>
      </tr>`;
    })
    .join("");
}

window.openCatalogBanners = (id) => {
  document.querySelectorAll("[data-catalog-tab]").forEach((b) => {
    b.classList.toggle("active", b.dataset.catalogTab === "banners");
  });
  $("catalogTabList")?.classList.remove("active");
  $("catalogTabBanners")?.classList.add("active");
  setTimeout(() => document.getElementById(`banner-url-${id}`)?.focus(), 100);
};

function getCustomers() {
  const map = new Map();
  for (const o of orders) {
    const key = (o.email || "").toLowerCase();
    if (!key) continue;
    const prev = map.get(key) || {
      name: o.full_name,
      email: o.email,
      phone: o.phone,
      orders: 0,
      spent: 0,
      last: o.created_at,
      city: o.city,
    };
    prev.orders += 1;
    if (o.status !== "cancelled") prev.spent += Number(o.total || 0);
    if (new Date(o.created_at) > new Date(prev.last)) {
      prev.last = o.created_at;
      prev.name = o.full_name;
      prev.city = o.city;
    }
    map.set(key, prev);
  }
  return [...map.values()].sort((a, b) => b.spent - a.spent);
}

function getFilteredSuppliers() {
  const q = ($("searchSuppliers")?.value ?? "").toLowerCase();
  const status = $("filterSupplierStatus")?.value ?? "";
  return suppliers.filter((s) => {
    if (status && s.status !== status) return false;
    if (
      q &&
      !`${s.businessName} ${s.contactName} ${s.email} ${s.phone} ${s.location} ${s.description}`
        .toLowerCase()
        .includes(q)
    ) {
      return false;
    }
    return true;
  });
}

function renderSupplierStats() {
  const el = $("supplierStats");
  if (!el) return;
  const approved = suppliers.filter((s) => s.status === "approved").length;
  const pending = suppliers.filter((s) => s.status === "pending").length;
  const suspended = suppliers.filter((s) => s.status === "suspended").length;
  const withProducts = suppliers.filter((s) => (s.productCount ?? 0) > 0).length;
  el.innerHTML = [
    renderKpiCard({ icon: "🏪", iconClass: "purple", label: "Total suppliers", value: suppliers.length, sub: "Marketplace sellers" }),
    renderKpiCard({ icon: "✅", iconClass: "green", label: "Approved", value: approved, sub: "Can list products" }),
    renderKpiCard({ icon: "⏳", iconClass: "amber", label: "Pending", value: pending, sub: "Awaiting review" }),
    renderKpiCard({ icon: "📦", iconClass: "blue", label: "With listings", value: withProducts, sub: `${suspended} suspended` }),
  ].join("");
}

function renderSupplierTabs() {
  const el = $("supplierTabs");
  if (!el) return;
  const counts = { "": suppliers.length, pending: 0, approved: 0, suspended: 0, rejected: 0 };
  suppliers.forEach((s) => {
    counts[s.status] = (counts[s.status] ?? 0) + 1;
  });
  const tabs = [
    { id: "", label: "All" },
    { id: "pending", label: "Pending" },
    { id: "approved", label: "Approved" },
    { id: "suspended", label: "Suspended" },
    { id: "rejected", label: "Rejected" },
  ];
  const current = $("filterSupplierStatus")?.value ?? "";
  el.innerHTML = tabs
    .map(
      (t) => `
    <button type="button" class="filter-tab${current === t.id ? " active" : ""}" data-status="${t.id}">
      ${t.label} <span class="tab-count">${counts[t.id] ?? 0}</span>
    </button>`
    )
    .join("");
  el.querySelectorAll("[data-status]").forEach((btn) => {
    btn.addEventListener("click", () => {
      $("filterSupplierStatus").value = btn.dataset.status;
      renderSuppliers();
    });
  });
}

function renderSuppliersCardGrid() {
  const grid = $("suppliersCardGrid");
  if (!grid) return;
  if (!suppliersTableReady) {
    grid.innerHTML = `<div class="empty" style="grid-column:1/-1">Run <code>server/supabase/suppliers.sql</code> in Supabase to enable suppliers.</div>`;
    return;
  }
  const list = getFilteredSuppliers();
  grid.innerHTML =
    list.length === 0
      ? `<div class="empty" style="grid-column:1/-1">No suppliers match your filters</div>`
      : list
          .map((s) => {
            const initials = escapeHtml(s.businessName.slice(0, 2).toUpperCase());
            const icon = s.logo
              ? `<img src="${escapeHtml(resolveUploadUrl(s.logo))}" alt="" />`
              : initials;
            return `
    <article class="resource-card">
      <div class="resource-card-head">
        <div class="resource-card-icon">${icon}</div>
        <div>
          <h3>${escapeHtml(s.businessName)}</h3>
          <span class="resource-tag">${SUPPLIER_STATUS_LABELS[s.status] ?? s.status}</span>
        </div>
      </div>
      <p class="resource-desc">${escapeHtml(s.description || s.location || "No description")}</p>
      <div class="resource-card-meta">
        <span>📍 ${escapeHtml(s.location || "—")}</span>
        <span>📦 ${s.productCount ?? 0} products</span>
        <span>💼 ${s.commissionRate}% commission</span>
      </div>
      <div class="resource-card-foot">
        <span style="font-size:0.72rem;color:var(--muted)">${escapeHtml(s.email)}</span>
        <button type="button" class="open-link" onclick="editSupplier('${s.id}')">Manage →</button>
      </div>
    </article>`;
          })
          .join("");
}

function renderSuppliers() {
  renderSupplierStats();
  renderSupplierTabs();
  renderSuppliersCardGrid();
  const list = getFilteredSuppliers();
  const tbody = $("suppliersTable");
  if (!tbody) return;
  if (!suppliersTableReady) {
    tbody.innerHTML = `<tr><td colspan="7"><div class="empty">Run <code>server/supabase/suppliers.sql</code> in Supabase SQL Editor to enable suppliers.</div></td></tr>`;
    return;
  }
  tbody.innerHTML =
    list.length === 0
      ? `<tr><td colspan="7"><div class="empty">No suppliers match your filters</div></td></tr>`
      : list
          .map((s) => {
            const logo = s.logo
              ? `<img class="product-thumb" src="${escapeHtml(resolveUploadUrl(s.logo))}" alt="" loading="lazy" />`
              : `<span class="brand-mark" style="width:36px;height:36px;font-size:0.7rem">${escapeHtml(s.businessName.slice(0, 2).toUpperCase())}</span>`;
            const actions = [];
            if (s.status === "pending") {
              actions.push(`<button type="button" class="btn btn-primary btn-sm" onclick="setSupplierStatus('${s.id}', 'approved')">Approve</button>`);
              actions.push(`<button type="button" class="btn btn-ghost btn-sm" onclick="setSupplierStatus('${s.id}', 'rejected')">Reject</button>`);
            } else if (s.status === "approved") {
              actions.push(`<button type="button" class="btn btn-ghost btn-sm" onclick="setSupplierStatus('${s.id}', 'suspended')">Suspend</button>`);
            } else if (s.status === "suspended") {
              actions.push(`<button type="button" class="btn btn-primary btn-sm" onclick="setSupplierStatus('${s.id}', 'approved')">Reinstate</button>`);
            } else if (s.status === "rejected") {
              actions.push(`<button type="button" class="btn btn-primary btn-sm" onclick="setSupplierStatus('${s.id}', 'approved')">Approve</button>`);
            }
            actions.push(`<button type="button" class="btn btn-secondary btn-sm" onclick="editSupplier('${s.id}')">Edit</button>`);
            if ((s.productCount ?? 0) > 0) {
              actions.push(`<button type="button" class="btn btn-ghost btn-sm" onclick="filterBySupplier('${s.id}')">Products</button>`);
            }
            return `
    <tr>
      <td>
        <div class="product-cell">
          ${logo}
          <div class="product-meta">
            <strong>${escapeHtml(s.businessName)}</strong>
            <small><code>${escapeHtml(s.id)}</code></small>
          </div>
        </div>
      </td>
      <td>${escapeHtml(s.contactName || "—")}<br><small style="color:var(--muted)">${escapeHtml(s.email)}</small>${s.phone ? `<br><small>${escapeHtml(s.phone)}</small>` : ""}</td>
      <td>${escapeHtml(s.location || "—")}</td>
      <td><strong>${s.productCount ?? 0}</strong></td>
      <td>${s.commissionRate}%</td>
      <td>${supplierStatusBadge(s.status)}</td>
      <td><div class="row-actions">${actions.join("")}</div></td>
    </tr>`;
          })
          .join("");
}

async function packagingApi(path, opts = {}) {
  const res = await fetch(PACKAGING_API + path, {
    headers: { "Content-Type": "application/json" },
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

async function loadPackaging() {
  try {
    const data = await packagingApi("");
    packagingMaterials = data.materials || [];
    packagingTableReady = true;
  } catch {
    packagingMaterials = [];
    packagingTableReady = false;
  }
}

function packagingStockBadge(m) {
  if (!m.active) return '<span class="badge badge-out">Inactive</span>';
  if (m.outOfStock) return '<span class="badge badge-out">Out</span>';
  if (m.lowStock) return '<span class="badge badge-low">Low</span>';
  return '<span class="badge badge-in">In stock</span>';
}

function getFilteredPackaging() {
  const q = ($("searchPackaging")?.value ?? "").toLowerCase();
  const type = $("filterPackagingType")?.value ?? "";
  const stock = $("filterPackagingStock")?.value ?? "";
  return packagingMaterials.filter((m) => {
    if (type && m.type !== type) return false;
    if (stock === "low" && !m.lowStock) return false;
    if (stock === "out" && !m.outOfStock) return false;
    if (stock === "inactive" && m.active !== false) return false;
    if (
      q &&
      !`${m.name} ${m.sku} ${m.notes} ${m.type} ${PACKAGING_TYPE_LABELS[m.type] || ""}`
        .toLowerCase()
        .includes(q)
    ) {
      return false;
    }
    return true;
  });
}

function renderPackagingStats() {
  const el = $("packagingStats");
  if (!el) return;
  const active = packagingMaterials.filter((m) => m.active !== false).length;
  const low = packagingMaterials.filter((m) => m.lowStock).length;
  const out = packagingMaterials.filter((m) => m.outOfStock).length;
  const value = packagingMaterials.reduce(
    (sum, m) => sum + Number(m.stockQuantity || 0) * Number(m.unitCost || 0),
    0
  );
  el.innerHTML = [
    renderKpiCard({ icon: "🥡", iconClass: "teal", label: "Materials", value: packagingMaterials.length, sub: `${active} active` }),
    renderKpiCard({ icon: "⚠️", iconClass: "amber", label: "Low stock", value: low, sub: "At or below reorder" }),
    renderKpiCard({ icon: "📭", iconClass: "purple", label: "Out of stock", value: out, sub: "Need restock" }),
    renderKpiCard({ icon: "💰", iconClass: "green", label: "Stock value", value: formatMoney(value), sub: "Qty × unit cost" }),
  ].join("");
}

function renderPackagingTabs() {
  const el = $("packagingTabs");
  if (!el) return;
  const counts = { "": packagingMaterials.length };
  Object.keys(PACKAGING_TYPE_LABELS).forEach((t) => {
    counts[t] = packagingMaterials.filter((m) => m.type === t).length;
  });
  const tabs = [{ id: "", label: "All" }, ...Object.entries(PACKAGING_TYPE_LABELS).map(([id, label]) => ({ id, label }))];
  const current = $("filterPackagingType")?.value ?? "";
  el.innerHTML = tabs
    .map(
      (t) => `
    <button type="button" class="filter-tab${current === t.id ? " active" : ""}" data-pkg-type="${t.id}">
      ${t.label} <span class="tab-count">${counts[t.id] ?? 0}</span>
    </button>`
    )
    .join("");
  el.querySelectorAll("[data-pkg-type]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if ($("filterPackagingType")) $("filterPackagingType").value = btn.dataset.pkgType;
      renderPackaging();
    });
  });
}

function renderPackagingCardGrid() {
  const grid = $("packagingCardGrid");
  if (!grid) return;
  if (!packagingTableReady) {
    grid.innerHTML = `<div class="empty" style="grid-column:1/-1">Run <code>server/supabase/packaging.sql</code> in Supabase, then <code>cd server && npm run seed:packaging</code>.</div>`;
    return;
  }
  const list = getFilteredPackaging().slice(0, 8);
  grid.innerHTML =
    list.length === 0
      ? `<div class="empty" style="grid-column:1/-1">No packaging materials match your filters</div>`
      : list
          .map((m) => {
            const typeLabel = PACKAGING_TYPE_LABELS[m.type] || m.type;
            return `
    <article class="resource-card">
      <div class="resource-card-head">
        <div class="resource-card-icon">🥡</div>
        <div>
          <h3>${escapeHtml(m.name)}</h3>
          <span class="resource-tag">${escapeHtml(typeLabel)}</span>
        </div>
      </div>
      <p class="resource-desc">${escapeHtml(m.notes || m.sku || "No notes")}</p>
      <div class="resource-card-meta">
        <span>📦 ${m.stockQuantity} ${escapeHtml(m.unit || "each")}</span>
        <span>🔁 Reorder @ ${m.reorderLevel}</span>
        <span>💵 ${formatMoney(m.unitCost)}</span>
      </div>
      <div class="resource-card-foot">
        ${packagingStockBadge(m)}
        <button type="button" class="open-link" onclick="editPackaging('${m.id}')">Manage →</button>
      </div>
    </article>`;
          })
          .join("");
}

function renderPackaging() {
  renderPackagingStats();
  renderPackagingTabs();
  renderPackagingCardGrid();
  const list = getFilteredPackaging();
  const tbody = $("packagingTable");
  if (!tbody) return;
  if (!packagingTableReady) {
    tbody.innerHTML = `<tr><td colspan="8"><div class="empty">Run <code>server/supabase/packaging.sql</code> in Supabase SQL Editor, then <code>npm run seed:packaging</code>.</div></td></tr>`;
    return;
  }
  tbody.innerHTML =
    list.length === 0
      ? `<tr><td colspan="8"><div class="empty">No packaging materials match your filters</div></td></tr>`
      : list
          .map((m) => {
            const typeLabel = PACKAGING_TYPE_LABELS[m.type] || m.type;
            return `
    <tr>
      <td><strong>${escapeHtml(m.name)}</strong>${m.notes ? `<br><small style="color:var(--muted)">${escapeHtml(m.notes)}</small>` : ""}</td>
      <td>${escapeHtml(typeLabel)}</td>
      <td><code>${escapeHtml(m.sku || "—")}</code></td>
      <td><strong>${m.stockQuantity}</strong> ${escapeHtml(m.unit || "")}</td>
      <td>${m.reorderLevel}</td>
      <td>${formatMoney(m.unitCost)}</td>
      <td>${packagingStockBadge(m)}</td>
      <td><div class="row-actions">
        <button type="button" class="btn btn-ghost btn-sm" onclick="adjustPackagingStock('${m.id}', 10)">+10</button>
        <button type="button" class="btn btn-ghost btn-sm" onclick="adjustPackagingStock('${m.id}', -1)">−1</button>
        <button type="button" class="btn btn-secondary btn-sm" onclick="editPackaging('${m.id}')">Edit</button>
      </div></td>
    </tr>`;
          })
          .join("");
}

function openPackagingDrawer(mode = "add") {
  $("overlay").classList.add("open");
  $("packagingDrawer").classList.add("open");
  document.body.style.overflow = "hidden";
  if (mode === "add") resetPackagingForm();
}

function closePackagingDrawer() {
  $("packagingDrawer")?.classList.remove("open");
  if (
    !$("drawer").classList.contains("open") &&
    !$("heroDrawer").classList.contains("open") &&
    !$("orderDrawer").classList.contains("open") &&
    !$("supplierDrawer").classList.contains("open")
  ) {
    $("overlay").classList.remove("open");
    document.body.style.overflow = "";
  }
}

function resetPackagingForm() {
  editingPackagingId = null;
  $("packagingForm")?.reset();
  $("packagingDrawerTitle").textContent = "Add packaging";
  $("packagingDrawerSubtitle").textContent = "Bags, crates, coolers & labels for fulfilment";
  $("packagingId").value = "";
  $("packagingType").value = "cooler_bag";
  $("packagingStock").value = 0;
  $("packagingReorder").value = 10;
  $("packagingUnitCost").value = 0;
  $("packagingUnit").value = "each";
  $("packagingActive").checked = true;
  $("deletePackagingBtn").style.display = "none";
  $("packagingSubmitBtn").textContent = "Save material";
}

window.editPackaging = (id) => {
  const m = packagingMaterials.find((x) => x.id === id);
  if (!m) return;
  editingPackagingId = id;
  $("packagingDrawerTitle").textContent = "Edit packaging";
  $("packagingDrawerSubtitle").textContent = `${m.name} · ${m.stockQuantity} in stock`;
  $("packagingId").value = id;
  $("packagingName").value = m.name;
  $("packagingType").value = m.type || "other";
  $("packagingSku").value = m.sku || "";
  $("packagingStock").value = m.stockQuantity;
  $("packagingReorder").value = m.reorderLevel;
  $("packagingUnitCost").value = m.unitCost;
  $("packagingUnit").value = m.unit || "each";
  $("packagingNotes").value = m.notes || "";
  $("packagingActive").checked = m.active !== false;
  $("deletePackagingBtn").style.display = "inline-flex";
  $("packagingSubmitBtn").textContent = "Save changes";
  openPackagingDrawer("edit");
};

window.adjustPackagingStock = async (id, delta) => {
  setLoading(true);
  try {
    await packagingApi(`/${encodeURIComponent(id)}/stock`, {
      method: "PATCH",
      body: JSON.stringify({ delta: Number(delta) }),
    });
    toast(delta > 0 ? "Stock increased" : "Stock decreased");
    await loadPackaging();
    renderPackaging();
    updateNavBadges();
  } catch (e) {
    toast(e.message, true);
  } finally {
    setLoading(false);
  }
};

function renderCustomers() {
  const q = ($("searchCustomers")?.value ?? "").toLowerCase();
  const list = getCustomers().filter(
    (c) => !q || `${c.name} ${c.email} ${c.city}`.toLowerCase().includes(q)
  );
  $("customersGrid").innerHTML =
    list.length === 0
      ? '<div class="empty" style="grid-column:1/-1;padding:3rem">No customers yet — derived from order history.</div>'
      : list
          .map(
            (c) => `
    <article class="customer-card">
      <h3>${escapeHtml(c.name)}</h3>
      <p class="email">${escapeHtml(c.email)}</p>
      <div class="stats">
        <span><strong>${c.orders}</strong> orders</span>
        <span><strong>${formatMoney(c.spent)}</strong> spent</span>
      </div>
      <p style="font-size:0.75rem;color:var(--muted);margin:0.75rem 0 0">Last order ${formatDateTime(c.last)} · ${escapeHtml(c.city || "")}</p>
    </article>`
          )
          .join("");
}

const STATUS_LABELS = {
  completed: "Completed",
  in_progress: "In progress",
  at_risk: "At risk",
  not_started: "Not started",
};

let integrationsCache = null;

function statusChip(status) {
  const key = STATUS_LABELS[status] ? status : "not_started";
  return `<span class="tech-status ${key}">${escapeHtml(STATUS_LABELS[key])}</span>`;
}

function renderIntegrationsDash(data) {
  const root = $("integrationsDash");
  if (!root || !data) return;
  const sc = data.scorecard || {};
  const live = sc.integrationsLive || { live: sc.completed ?? 0, total: sc.total ?? 0 };
  const otherRows = (data.otherIntegrations || [])
    .map(
      (r) => `<tr>
      <td class="tech-dash-name">${escapeHtml(r.name || "—")}</td>
      <td>${escapeHtml(r.owner || "—")}</td>
      <td>${statusChip(r.status)}</td>
      <td>${escapeHtml(r.weeklyProgress || "—")}</td>
      <td>${escapeHtml(r.dependency || "—")}</td>
      <td>${escapeHtml(r.nextStep || "—")}</td>
      <td>${escapeHtml(r.timeline || "—")}</td>
    </tr>`
    )
    .join("");
  const majorRows = (data.majorIntegrations || [])
    .map(
      (r) => `<tr>
      <td class="tech-dash-name">${escapeHtml(r.company || "—")}</td>
      <td>${escapeHtml(r.touchPoint || "—")}</td>
      <td>${escapeHtml(r.owner || "—")}</td>
      <td>${statusChip(r.status)}</td>
      <td>${escapeHtml(r.strategicValue || "—")}</td>
      <td>${escapeHtml(r.weeklyProgress || "—")}</td>
      <td>${escapeHtml(r.dependency || "—")}</td>
      <td>${escapeHtml(r.nextStep || "—")}</td>
      <td>${escapeHtml(r.timeline || "—")}</td>
    </tr>`
    )
    .join("");
  const keyHtml = (data.statusKey || [])
    .map((k, i) => {
      const sep = i ? `<span class="tech-dash-key-sep">·</span>` : "";
      return `${sep}<span class="tech-status ${escapeHtml(k.id)}">${escapeHtml(k.label)}</span>`;
    })
    .join("");

  root.innerHTML = `
    <div class="tech-dash-toolbar">
      <button type="button" class="btn btn-secondary" id="refreshIntegrationsBtn">Refresh</button>
    </div>
    <header class="tech-dash-header">
      <div>
        <span class="tech-dash-tag">${escapeHtml(data.tag || "TECHNOLOGY DASHBOARD")}</span>
        <h2 class="tech-dash-title">${escapeHtml(data.title || "Integrations")}</h2>
        <p class="tech-dash-sub">Week ending ${escapeHtml(data.weekEndingLabel || data.weekEnding || "—")} · ${escapeHtml(data.subtitle || "status, dependencies and go-live timelines")}</p>
      </div>
      <div class="tech-dash-live">
        <span class="tech-dash-live-label">Integrations live</span>
        <span class="tech-dash-live-value">${escapeHtml(String(live.live))} of ${escapeHtml(String(live.total))}</span>
        <span class="tech-dash-live-meta">${escapeHtml(String(data.addedThisWeek ?? 0))} added this week</span>
      </div>
    </header>
    <p class="tech-dash-summary">${escapeHtml(data.summary || "")}</p>
    <div class="tech-dash-scorecard" role="list">
      <div class="tech-dash-kpi" role="listitem"><span class="tech-dash-kpi-label">Total integrations</span><span class="tech-dash-kpi-value">${sc.total ?? 0}</span></div>
      <div class="tech-dash-kpi" role="listitem"><span class="tech-dash-kpi-label">Completed</span><span class="tech-dash-kpi-value">${sc.completed ?? 0}</span></div>
      <div class="tech-dash-kpi" role="listitem"><span class="tech-dash-kpi-label">In progress</span><span class="tech-dash-kpi-value">${sc.inProgress ?? 0}</span></div>
      <div class="tech-dash-kpi" role="listitem"><span class="tech-dash-kpi-label">At risk / blocked</span><span class="tech-dash-kpi-value is-risk">${sc.atRisk ?? 0}</span></div>
      <div class="tech-dash-kpi" role="listitem"><span class="tech-dash-kpi-label">Go-live in next 2 weeks</span><span class="tech-dash-kpi-value">${sc.goLiveNext2Weeks ?? 0}</span></div>
    </div>
    <h3 class="tech-dash-section-title">Other integrations</h3>
    <div class="tech-dash-table-wrap">
      <table class="tech-dash-table">
        <thead>
          <tr>
            <th>Integration</th><th>Owner</th><th>Status</th><th>Weekly progress</th><th>Dependency</th><th>Next step</th><th>Timeline</th>
          </tr>
        </thead>
        <tbody>${otherRows || `<tr><td colspan="7">No rows</td></tr>`}</tbody>
      </table>
    </div>
    <h3 class="tech-dash-section-title">Major integrations</h3>
    <div class="tech-dash-table-wrap">
      <table class="tech-dash-table">
        <thead>
          <tr>
            <th>Company</th><th>Touch point</th><th>Owner</th><th>Status</th><th>Strategic value</th><th>Weekly progress</th><th>Dependency</th><th>Next step</th><th>Timeline</th>
          </tr>
        </thead>
        <tbody>${majorRows || `<tr><td colspan="9">No rows</td></tr>`}</tbody>
      </table>
    </div>
    <footer class="tech-dash-foot">
      <div class="tech-dash-key"><span>Status key:</span> ${keyHtml}</div>
      <div class="tech-dash-brand">${escapeHtml(data.footer || "One Source · Weekly Performance · Internal")}</div>
    </footer>`;

  $("refreshIntegrationsBtn")?.addEventListener("click", () => {
    loadIntegrations({ force: true }).catch((err) => toast(err.message, true));
  });
}

async function loadIntegrations({ force = false } = {}) {
  const root = $("integrationsDash");
  if (!root) return;
  if (!force && integrationsCache) {
    renderIntegrationsDash(integrationsCache);
    return;
  }
  root.innerHTML = `<div class="tech-dash-loading">Loading integrations…</div>`;
  const data = await fetchJson("/api/admin/integrations");
  integrationsCache = data;
  renderIntegrationsDash(data);
}

function renderSettings() {
  const links = $("settingsLinks");
  if (links) {
    links.innerHTML = `
      <p style="margin:0 0 1rem;display:flex;align-items:center;gap:0.85rem;flex-wrap:wrap">
        <img src="/admin/brand/logo-primary.png" alt="One Source" width="52" height="52" style="border-radius:50%;object-fit:cover;background:#fff;border:1px solid var(--border);box-shadow:0 2px 8px rgba(21,47,38,.08)" />
        <img src="/admin/brand/logo-icon.png" alt="" width="40" height="40" style="border-radius:50%;object-fit:cover;background:#fff;border:1px solid var(--border)" />
        <img src="/admin/brand/logo-horizontal.png" alt="" height="32" style="height:32px;width:auto;max-width:200px;object-fit:contain;background:#2e5e4a;border-radius:8px;padding:6px 10px" />
      </p>
      <p style="margin:0 0 0.75rem"><strong>Storefront</strong><br><a href="${SHOP}" target="_blank" rel="noopener">${SHOP}</a></p>
      <p style="margin:0 0 0.75rem"><strong>Admin API</strong><br><code>${location.origin}/api</code></p>
      <p style="margin:0 0 0.75rem"><strong>Integrations dashboard</strong><br><a href="/admin/integrations">/admin/integrations</a></p>
      <p style="margin:0"><strong>Uploads</strong><br><code>${location.origin}/uploads/</code></p>`;
  }
  const setup = $("setupChecklist");
  if (setup) {
    const checks = [
      { ok: productsTotal > 0 || (adminStats?.products ?? 0) > 0, label: "Products loaded", hint: "cd server && npm run dev" },
      { ok: categoriesTableReady, label: "Categories table", hint: "server/supabase/categories.sql" },
      { ok: heroSlides.length > 0, label: "Hero slides", hint: "server/supabase/hero-slides.sql + npm run seed:hero" },
      { ok: orders.length >= 0, label: "Orders table", hint: "server/supabase/orders.sql" },
      { ok: suppliersTableReady, label: "Suppliers table", hint: "server/supabase/suppliers.sql" },
      { ok: packagingTableReady, label: "Packaging table", hint: "server/supabase/packaging.sql + npm run seed:packaging" },
    ];
    setup.innerHTML = checks
      .map(
        (c) => `
      <li>
        <span class="setup-icon ${c.ok ? "ok" : "pending"}">${c.ok ? "✓" : "!"}</span>
        <div><strong>${c.label}</strong><br><span style="font-size:0.8rem;color:var(--muted)">${c.hint}</span></div>
      </li>`
      )
      .join("");
  }
}

async function exportProductsCsv(filters) {
  setLoading(true);
  let rows;
  try {
    rows = await fetchAllAdminProducts(filters);
  } catch (e) {
    toast(e.message, true);
    return;
  } finally {
    setLoading(false);
  }
  const headers = ["id", "title", "category", "supplierId", "price", "originalPrice", "stockQuantity", "inStock", "unit", "rating", "reviewCount", "prime", "image"];
  const lines = [headers.join(",")];
  for (const p of rows) {
    lines.push(
      headers
        .map((h) => {
          const v = p[h];
          const s = v == null ? "" : String(v);
          return s.includes(",") || s.includes('"') ? `"${s.replace(/"/g, '""')}"` : s;
        })
        .join(",")
    );
  }
  const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `one-source-products-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
  toast(`Exported ${rows.length} products`);
}

function renderAll() {
  renderDashboard();
  renderAnalytics();
  renderProductsTable();
  renderInventory();
  renderCatalog();
  renderCategories();
  renderHeroSlides();
  renderSuppliers();
  renderPackaging();
  renderOrdersTable();
  renderCustomers();
  renderSettings();
  updateNavBadges();
  updateTopbarMeta();
}

window.filterByCategory = (id) => {
  switchView("products");
  $("filterCategory").value = id;
  productsPage = 1;
  refreshProductsTable().catch((e) => toast(e.message, true));
};

window.filterBySupplier = (id) => {
  switchView("products");
  $("filterSupplier").value = id;
  productsPage = 1;
  refreshProductsTable().catch((e) => toast(e.message, true));
};

function switchView(name) {
  currentView = name;
  closeDrawer();
  closeHeroDrawer();
  closeNotificationDrawer();
  closeSupplierDrawer();
  closePackagingDrawer();
  closeOrderDrawer();
  document.querySelectorAll(".nav-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.view === name);
  });
  document.querySelectorAll(".view").forEach((v) => {
    v.classList.toggle("active", v.id === `view-${name}`);
  });
  $("pageTitle").textContent = viewTitles[name] || name;
  updatePageHeader();
  const hideAdd = ["orders", "customers", "analytics", "settings", "integrations", "catalog", "kitchen-collage", "medconnect"].includes(name);
  $("addProductBtn").style.display = hideAdd ? "none" : "";
  const addBtn = $("addProductBtn");
  if (addBtn) {
    addBtn.className = "btn btn-primary btn-icon-label";
    addBtn.innerHTML =
      name === "hero"
        ? addHeroBtnHtml
        : name === "notifications"
          ? addNotificationBtnHtml
          : name === "suppliers"
            ? addSupplierBtnHtml
            : name === "packaging"
              ? addPackagingBtnHtml
              : addProductBtnDefaultHtml;
  }
  $("exportCsvBtn").style.display = name === "products" ? "" : "none";
  if (name === "medconnect") loadMedConnectOnboarding().catch((err) => toast(err.message, true));
  if (name === "orders") loadOrders();
  if (name === "support") loadSupportThreads().catch((err) => toast(err.message, true));
  if (name === "packaging") loadPackaging().then(() => renderPackaging());
  if (name === "notifications") {
    loadNotifications().catch((err) => toast(err.message, true));
  }
  if (name === "kitchen-collage") {
    loadKitchenCollage().catch((err) => toast(err.message, true));
  }
  if (name === "integrations") {
    loadIntegrations().catch((err) => {
      const root = $("integrationsDash");
      if (root) root.innerHTML = `<div class="tech-dash-error">${escapeHtml(err.message || "Failed to load")}</div>`;
      toast(err.message, true);
    });
  }
  // Keep a shareable System URL for the integrations dashboard.
  if (name === "integrations") {
    if (location.pathname !== "/admin/integrations" && location.pathname !== "/admin/integrations/") {
      history.replaceState(null, "", "/admin/integrations");
    }
  } else if (location.pathname.startsWith("/admin/integrations")) {
    history.replaceState(null, "", "/admin");
  }
  if (name === "sidebar") return;
  document.getElementById("sidebar")?.classList.remove("open");
  document.getElementById("sidebarBackdrop")?.classList.remove("show");
}

function openDrawer(mode = "add") {
  $("overlay").classList.add("open");
  $("drawer").classList.add("open");
  document.body.style.overflow = "hidden";
  if (mode === "add") resetForm();
}

function closeDrawer() {
  $("drawer").classList.remove("open");
  if (
    !$("heroDrawer").classList.contains("open") &&
    !$("supplierDrawer").classList.contains("open") &&
    !$("packagingDrawer")?.classList.contains("open") &&
    !$("orderDrawer").classList.contains("open")
  ) {
    $("overlay").classList.remove("open");
    document.body.style.overflow = "";
  }
}

function confirmDialog(title, message, onOk) {
  $("confirmTitle").textContent = title;
  $("confirmMessage").textContent = message;
  $("confirmModal").classList.add("open");
  confirmCallback = onOk;
}

function closeConfirm() {
  $("confirmModal").classList.remove("open");
  confirmCallback = null;
}

/** Patch one product in the visible lists without reloading the catalogue. */
function applyProductUpdate(updated) {
  if (!updated) return;
  const slim = slimProduct(updated);
  productCache.set(slim.id, slim);
  products = products.map((p) => (p.id === slim.id ? { ...p, ...slim } : p));
  inventoryRows = inventoryRows.map((p) => (p.id === slim.id ? { ...p, ...slim } : p));
  renderProductsTable();
  renderInventory();
}

window.quickStock = async (id, qty) => {
  try {
    const data = await api(`/${encodeURIComponent(id)}/stock`, {
      method: "PATCH",
      body: JSON.stringify({ stockQuantity: Number(qty) }),
    });
    toast("Stock updated");
    applyProductUpdate(data.product);
    loadAdminStats().then(() => renderDashboard()).catch(() => {});
  } catch (e) {
    toast(e.message, true);
  }
};

window.adjustStock = async (id, delta) => {
  const p = productCache.get(id);
  if (!p) return;
  const next = Math.max(0, p.stockQuantity + delta);
  await quickStock(id, next);
};

function confirmProductDeletion(ids, { closeEditor = false } = {}) {
  const validIds = [...new Set(ids)].filter(Boolean);
  if (!validIds.length) return;
  const count = validIds.length;
  const first = productCache.get(validIds[0]);
  const title = count === 1 ? "Delete product" : `Delete ${count} products`;
  const message =
    count === 1
      ? `Permanently remove “${first?.title || validIds[0]}” from the catalogue and shop?`
      : `Permanently remove ${count} selected products from the catalogue and shop?`;

  confirmDialog(title, message, async () => {
    closeConfirm();
    setLoading(true);
    let deleted = 0;
    try {
      for (const id of validIds) {
        await api(`/${encodeURIComponent(id)}`, { method: "DELETE" });
        selectedProductIds.delete(id);
        productCache.delete(id);
        deleted++;
      }
      if (closeEditor) {
        closeDrawer();
        resetForm();
      }
      await loadProducts(false);
      toast(deleted === 1 ? "Product deleted" : `${deleted} products deleted`);
    } catch (e) {
      await loadProducts(false);
      const prefix = deleted ? `${deleted} deleted before an error. ` : "";
      toast(prefix + e.message, true);
    } finally {
      setLoading(false);
    }
  });
}

window.deleteProduct = (id) => {
  confirmProductDeletion([id]);
};

let editingDetails = {};

function fillProductInfo(p) {
  const d = p?.details && typeof p.details === "object" ? p.details : {};
  editingDetails = d;
  $("published").checked = p ? p.published !== false : true;
  const hint = $("hiddenReasonHint");
  const reasons = Array.isArray(d.hiddenReason) ? d.hiddenReason : [];
  hint.hidden = !reasons.length;
  hint.textContent = reasons.length ? `Needs attention: ${reasons.join(", ")}` : "";
  $("infoBrand").value = d.brand || "";
  $("infoOrigin").value = d.origin || "";
  $("infoIngredients").value = d.ingredients || "";
  $("infoAllergens").value = (d.allergens || []).join(", ");
  $("infoAllergenStatement").value = d.allergenStatement || "";
  $("infoHowToUse").value = d.howToUse || "";
  $("infoStorage").value = d.storage || "";
  $("infoCare").value = d.care || "";
  $("infoWarnings").value = (d.warnings || []).join("\n");
}

function readProductInfo() {
  const text = (id) => $(id).value.trim() || undefined;
  const list = (id, sep) => $(id).value.split(sep).map((s) => s.trim()).filter(Boolean);
  const details = {
    ...editingDetails,
    brand: text("infoBrand"),
    origin: text("infoOrigin"),
    ingredients: text("infoIngredients"),
    allergens: list("infoAllergens", ","),
    allergenStatement: text("infoAllergenStatement"),
    howToUse: text("infoHowToUse"),
    storage: text("infoStorage"),
    care: text("infoCare"),
    warnings: list("infoWarnings", "\n"),
  };
  if ($("published").checked) delete details.hiddenReason;
  return JSON.parse(JSON.stringify(details));
}

/** List rows are slim (no description/details); the editor needs the full product. */
async function fetchFullProduct(id) {
  setLoading(true);
  try {
    const data = await api(`/${encodeURIComponent(id)}?admin=true`);
    return data.product;
  } catch (e) {
    toast(e.message, true);
    return null;
  } finally {
    setLoading(false);
  }
}

window.editProduct = async (id) => {
  const p = await fetchFullProduct(id);
  if (!p) return;
  editingId = id;
  $("drawerTitle").textContent = "Edit product";
  $("drawerSubtitle").textContent = `SKU ${id} · Last updated ${p.updatedAt ? new Date(p.updatedAt).toLocaleString("en-GB") : "—"}`;
  $("editId").value = id;
  $("id").value = id;
  $("id").disabled = true;
  $("title").value = p.title;
  $("price").value = p.price;
  $("originalPrice").value = p.originalPrice ?? "";
  $("stockQuantity").value = p.stockQuantity;
  $("unit").value = p.unit;
  $("category").value = p.category;
  $("supplierId").value = p.supplierId ?? "";
  $("image").value = p.image;
  $("rating").value = p.rating;
  $("reviewCount").value = p.reviewCount;
  $("prime").checked = p.prime;
  $("description").value = p.description;
  $("delivery").value = p.delivery;
  fillProductInfo(p);
  $("deleteBtn").style.display = "inline-flex";
  $("submitBtn").textContent = "Save changes";
  updatePreview();
  openDrawer("edit");
};

window.duplicateProduct = async (id) => {
  const p = await fetchFullProduct(id);
  if (!p) return;
  editingId = null;
  $("drawerTitle").textContent = "Duplicate product";
  $("drawerSubtitle").textContent = "Based on " + p.title;
  $("editId").value = "";
  $("id").value = "";
  $("id").disabled = false;
  $("title").value = p.title + " (copy)";
  $("price").value = p.price;
  $("originalPrice").value = p.originalPrice ?? "";
  $("stockQuantity").value = p.stockQuantity;
  $("unit").value = p.unit;
  $("category").value = p.category;
  $("supplierId").value = p.supplierId ?? "";
  $("image").value = p.image;
  $("rating").value = p.rating;
  $("reviewCount").value = 0;
  $("prime").checked = p.prime;
  $("description").value = p.description;
  $("delivery").value = p.delivery;
  fillProductInfo(p);
  $("deleteBtn").style.display = "none";
  $("submitBtn").textContent = "Create duplicate";
  updatePreview();
  openDrawer("add");
};

function resetForm() {
  editingId = null;
  $("productForm").reset();
  fillProductInfo(null);
  $("drawerTitle").textContent = "Add product";
  $("drawerSubtitle").textContent = "New listing appears on the shop when stock > 0";
  $("editId").value = "";
  $("id").disabled = false;
  $("stockQuantity").value = 100;
  $("prime").checked = true;
  $("supplierId").value = "";
  $("delivery").value = "FREE same-day delivery Tomorrow";
  $("rating").value = 4.5;
  $("deleteBtn").style.display = "none";
  $("submitBtn").textContent = "Save product";
  $("preview").classList.remove("visible");
}

function resolveUploadUrl(url) {
  if (!url) return "";
  if (url.startsWith("http://") || url.startsWith("https://") || url.startsWith("/")) {
    return url;
  }
  return url;
}

function updatePreview() {
  const url = resolveUploadUrl($("image").value.trim());
  const img = $("preview");
  if (url) {
    img.src = url;
    img.classList.add("visible");
    img.onerror = () => {
      console.error("[admin] image failed to load:", url);
      toast("Image URL did not load — check server is running on :3001", true);
    };
  } else {
    img.classList.remove("visible");
  }
}

let categoriesTableReady = true;
let categoriesCanDelete = false;

async function loadCategories() {
  let cats = [];
  try {
    const data = await categoriesApi("?admin=true");
    cats = data.categories;
    categoriesCanDelete = data.canDelete === true;
  } catch (e) {
    try {
      const data = await api("/categories?admin=true");
      cats = data.categories;
      categoriesCanDelete = data.canDelete === true;
    } catch {
      categoriesTableReady = false;
      categoriesCanDelete = false;
      throw e;
    }
  }
  categories = cats;
  categoriesTableReady = true;
  const opts = cats.map((c) => `<option value="${c.id}">${c.icon} ${c.name}</option>`).join("");
  $("category").innerHTML = opts;
  $("filterCategory").innerHTML =
    '<option value="">All categories</option>' +
    cats.map((c) => `<option value="${c.id}">${c.icon} ${c.name}</option>`).join("");
  populateSupplierSelects();
}

/** Refresh the paged product tables and the server-side catalogue stats. */
async function loadProducts(showLoader = true) {
  if (showLoader) setLoading(true);
  try {
    // Open the primary table first. On a cold database, competing catalogue
    // requests can exhaust the statement timeout even though each is fast alone.
    await refreshProductsTable();
    lastRefresh = new Date();
    renderAll();
    // Inventory and analytics are secondary to opening the portal.
    void Promise.allSettled([refreshInventory(), loadAdminStats()]).then(async (results) => {
      const failures = results.filter((result) => result.status === "rejected");
      if (failures.length) console.warn("[admin] background refresh failed", failures);
      renderAll();
      // COUNT(*) is intentionally last. It updates the displayed total once it
      // finishes without competing with the tables and dashboard for the DB.
      await loadExactProductCount().catch((error) => {
        console.warn("[admin] exact product count failed", error);
      });
    });
    showError(null);
  } catch (e) {
    showError(describeLoadError(e));
    toast(e.message, true);
  } finally {
    if (showLoader) setLoading(false);
  }
}

// Events
document.querySelectorAll(".nav-btn").forEach((btn) => {
  btn.addEventListener("click", () => switchView(btn.dataset.view));
});
document.querySelectorAll("[data-view]").forEach((el) => {
  if (el.classList.contains("nav-btn")) return;
  el.addEventListener("click", () => switchView(el.dataset.view));
});

$("orderAlertMuteBtn")?.addEventListener("click", () => {
  orderAlertsMuted = !orderAlertsMuted;
  localStorage.setItem("os_admin_order_mute", orderAlertsMuted ? "1" : "0");
  updateOrderMuteButton();
  if (!orderAlertsMuted) playOrderRingtone();
});

$("orderAlertDismissBtn")?.addEventListener("click", dismissOrderAlert);

$("orderAlertViewBtn")?.addEventListener("click", () => {
  if (pendingAlertOrderId) {
    switchView("orders");
    viewOrder(pendingAlertOrderId);
  }
  dismissOrderAlert();
});

$("sidebarNewBtn")?.addEventListener("click", () => {
  if (currentView === "suppliers") {
    resetSupplierForm();
    openSupplierDrawer("add");
  } else if (currentView === "packaging") {
    resetPackagingForm();
    openPackagingDrawer("add");
  } else if (currentView === "hero") {
    resetHeroForm();
    openHeroDrawer("add");
  } else if (currentView === "notifications") {
    resetNotificationForm();
    openNotificationDrawer("add");
  } else {
    switchView("products");
    resetForm();
    openDrawer("add");
  }
});

$("globalSearch")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    const q = e.target.value.trim().toLowerCase();
    if (!q) return;
    if (q.includes("order") || q.startsWith("#")) {
      switchView("orders");
      $("searchOrders").value = q.replace("#", "");
      renderOrdersTable();
    } else if (q.includes("medconnect") || q.includes("clinician") || q.includes("pharmacy")) {
      switchView("medconnect");
    } else if (q.includes("supplier") || q.includes("seller")) {
      switchView("suppliers");
      $("searchSuppliers").value = q;
      renderSuppliers();
    } else if (q.includes("packag") || q.includes("cooler") || q.includes("crate")) {
      switchView("packaging");
      $("searchPackaging").value = q;
      renderPackaging();
    } else {
      switchView("products");
      $("searchProducts").value = q;
      productsPage = 1;
      refreshProductsTable().catch((e) => toast(e.message, true));
    }
  }
});

document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === "k") {
    e.preventDefault();
    $("globalSearch")?.focus();
  }
});

$("addProductBtn").addEventListener("click", () => {
  if (currentView === "hero") {
    resetHeroForm();
    openHeroDrawer("add");
  } else if (currentView === "notifications") {
    resetNotificationForm();
    openNotificationDrawer("add");
  } else if (currentView === "suppliers") {
    resetSupplierForm();
    openSupplierDrawer("add");
  } else if (currentView === "packaging") {
    resetPackagingForm();
    openPackagingDrawer("add");
  } else {
    resetForm();
    openDrawer("add");
  }
});
$("closeDrawer").addEventListener("click", closeDrawer);
$("closeHeroDrawer").addEventListener("click", closeHeroDrawer);
$("closeNotificationDrawer")?.addEventListener("click", closeNotificationDrawer);
$("closeSupplierDrawer")?.addEventListener("click", closeSupplierDrawer);
$("closePackagingDrawer")?.addEventListener("click", closePackagingDrawer);
$("overlay").addEventListener("click", () => {
  closeDrawer();
  closeHeroDrawer();
  closeNotificationDrawer();
  closeSupplierDrawer();
  closePackagingDrawer();
  closeOrderDrawer();
});
$("closeOrderDrawer").addEventListener("click", closeOrderDrawer);

$("showInactiveNotifications")?.addEventListener("change", renderNotifications);
$("resetNotificationFormBtn")?.addEventListener("click", resetNotificationForm);
$("deactivateNotificationBtn")?.addEventListener("click", async () => {
  if (!editingNotificationId) return;
  await deactivateNotification(editingNotificationId);
  closeNotificationDrawer();
});
$("notificationForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const payload = {
    title: $("notificationTitle").value.trim(),
    body: $("notificationBody").value.trim(),
    href: $("notificationHref").value.trim(),
    audience: $("notificationAudience").value,
    active: $("notificationActive").checked,
  };
  if (!payload.title || !payload.body) {
    toast("Title and message are required", true);
    return;
  }
  try {
    setLoading(true);
    const editing = Boolean(editingNotificationId);
    const url = editing
      ? `${NOTIFICATIONS_API}/${encodeURIComponent(editingNotificationId)}`
      : NOTIFICATIONS_API;
    const res = await fetch(url, {
      method: editing ? "PUT" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Failed to save notification");
    toast(editing ? "Notification updated" : "Notification sent to the app");
    closeNotificationDrawer();
    await loadNotifications();
  } catch (err) {
    toast(err.message, true);
  } finally {
    setLoading(false);
  }
});

async function saveOrderStatus() {
  const errEl = $("orderSaveError");
  errEl.style.display = "none";
  errEl.textContent = "";

  if (!editingOrderId) {
    toast("Open an order first", true);
    return;
  }

  const status = $("orderStatusSelect").value;
  const btn = $("saveOrderStatusBtn");
  btn.disabled = true;
  btn.textContent = "Saving…";

  try {
    const data = await ordersApi(`/${encodeURIComponent(editingOrderId)}`, {
      method: "PATCH",
      body: JSON.stringify({
        status,
        packagingMaterialId: $("orderPackagingMaterial")?.value || null,
        packagingNotes: $("orderPackagingNotes")?.value ?? "",
      }),
    });
    if (!data.order) throw new Error("No order returned from server");

    const idx = orders.findIndex((o) => o.id === editingOrderId);
    if (idx >= 0) orders[idx] = data.order;

    let msg = "Order status updated";
    const needsEmail = status === "confirmed" || status === "out_for_delivery" || status === "delivered";
    if (data.emailSent === "smtp_not_configured" && needsEmail) {
      msg = "Status saved — configure SMTP in server .env to email customers";
      toast(msg, true);
    } else if (status === "confirmed" && data.emailSent) {
      toast("Order confirmed — customer notified by email");
    } else if (status === "packed") {
      toast("Order packed — packaging stock updated if a material was selected");
      await loadPackaging().catch(() => {});
      renderPackaging();
      updateNavBadges();
    } else if (status === "out_for_delivery" && data.emailSent) {
      toast("Order dispatched — customer notified by email");
    } else if (status === "delivered" && data.emailSent) {
      toast("Order delivered — customer notified by email");
    } else {
      toast(msg);
    }
    renderOrdersTable();
    renderDashboard();
    renderOrderDrawer(data.order);
  } catch (e) {
    const msg = e.message || "Failed to save status";
    errEl.textContent = msg;
    errEl.style.display = "block";
    toast(msg, true);
  } finally {
    btn.disabled = false;
    btn.textContent = "Save status";
  }
}

$("saveOrderStatusBtn").addEventListener("click", (e) => {
  e.preventDefault();
  e.stopPropagation();
  saveOrderStatus();
});

$("refreshBtn").addEventListener("click", async () => {
  setLoading(true);
  try {
    await loadHeroSlides().catch(() => {});
    await loadKitchenCollage().catch(() => {});
    await loadNotifications().catch(() => {});
    await loadSuppliers().catch(() => {});
    await loadPackaging().catch(() => {});
    await loadOrders().catch(() => {});
    await loadProducts(false);
  } finally {
    setLoading(false);
  }
});

$("searchOrders")?.addEventListener("input", () => {
  ordersPage = 1;
  renderOrdersTable();
});
$("filterOrderStatus")?.addEventListener("change", () => {
  ordersPage = 1;
  renderOrdersTable();
});
$("filterOrderType")?.addEventListener("change", () => {
  ordersPage = 1;
  renderOrdersTable();
});
$("ordersPageSize")?.addEventListener("change", () => {
  ordersPage = 1;
  renderOrdersTable();
});
$("searchCustomers")?.addEventListener("input", renderCustomers);
$("searchSuppliers")?.addEventListener("input", renderSuppliers);
$("filterSupplierStatus")?.addEventListener("change", renderSuppliers);
$("searchPackaging")?.addEventListener("input", renderPackaging);
$("filterPackagingType")?.addEventListener("change", renderPackaging);
$("filterPackagingStock")?.addEventListener("change", renderPackaging);
$("showInactiveHero")?.addEventListener("change", (e) => {
  showInactiveHero = e.target.checked;
  renderHeroSlides();
});
$("exportCsvBtn")?.addEventListener("click", () => {
  const { sort: _sort, dir: _dir, ...filters } = productFilterParams();
  exportProductsCsv(filters);
});
$("exportAllCsvBtn")?.addEventListener("click", () => exportProductsCsv({}));
$("refreshAllBtn")?.addEventListener("click", () => $("refreshBtn")?.click());
$("bulkSetStockBtn")?.addEventListener("click", async () => {
  const qty = Number($("bulkStockValue")?.value ?? 0);
  const ids = [...selectedProductIds];
  if (!ids.length) return;
  setLoading(true);
  try {
    for (const id of ids) {
      await api(`/${id}/stock`, {
        method: "PATCH",
        body: JSON.stringify({ stockQuantity: qty }),
      });
    }
    toast(`Updated stock for ${ids.length} products`);
    selectedProductIds.clear();
    await loadProducts(false);
  } catch (e) {
    toast(e.message, true);
  } finally {
    setLoading(false);
  }
});
$("bulkDeleteBtn")?.addEventListener("click", () => {
  confirmProductDeletion([...selectedProductIds]);
});
$("bulkClearBtn")?.addEventListener("click", () => {
  selectedProductIds.clear();
  renderProductsTable();
});
$("menuToggle")?.addEventListener("click", () => {
  $("sidebar")?.classList.toggle("open");
  $("sidebarBackdrop")?.classList.toggle("show");
});
$("sidebarBackdrop")?.addEventListener("click", () => {
  $("sidebar")?.classList.remove("open");
  $("sidebarBackdrop")?.classList.remove("show");
});
document.querySelectorAll("[data-catalog-tab]").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("[data-catalog-tab]").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    $("catalogTabList")?.classList.toggle("active", btn.dataset.catalogTab === "list");
    $("catalogTabBanners")?.classList.toggle("active", btn.dataset.catalogTab === "banners");
  });
});

function reloadProductsFromFirstPage() {
  productsPage = 1;
  refreshProductsTable().catch((e) => toast(e.message, true));
}
const reloadProductsDebounced = debounce(reloadProductsFromFirstPage, 350);

$("searchProducts")?.addEventListener("input", reloadProductsDebounced);
for (const id of ["filterCategory", "filterSupplier", "filterStock", "filterPrime", "filterSale", "productsPageSize"]) {
  $(id)?.addEventListener("change", reloadProductsFromFirstPage);
}
document.querySelectorAll("th.sortable").forEach((th) => {
  th.addEventListener("click", () => {
    const key = th.dataset.sort;
    if (productsSort.key === key) {
      productsSort.dir = productsSort.dir === "asc" ? "desc" : "asc";
    } else {
      productsSort = { key, dir: "asc" };
    }
    reloadProductsFromFirstPage();
  });
});
function reloadInventoryFromFirstPage() {
  inventoryPage = 1;
  refreshInventory().catch((e) => toast(e.message, true));
}
$("searchInventory").addEventListener("input", debounce(reloadInventoryFromFirstPage, 350));
$("filterInvStock").addEventListener("change", reloadInventoryFromFirstPage);

$("image").addEventListener("input", updatePreview);
$("uploadProductImageBtn").addEventListener("click", async () => {
  const file = $("imageFile").files?.[0];
  await uploadImageFile(file, {
    folder: "products",
    urlInputId: "image",
    previewFn: updatePreview,
  });
  $("imageFile").value = "";
});
$("resetFormBtn").addEventListener("click", resetForm);

$("deleteBtn").addEventListener("click", () => {
  if (!editingId) return;
  confirmProductDeletion([editingId], { closeEditor: true });
});

$("confirmCancel").addEventListener("click", closeConfirm);
$("confirmBackdrop").addEventListener("click", closeConfirm);
$("confirmOk").addEventListener("click", () => {
  if (confirmCallback) confirmCallback();
});

$("productForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const body = {
    id: $("id").value.trim() || undefined,
    title: $("title").value,
    price: Number($("price").value),
    originalPrice: $("originalPrice").value ? Number($("originalPrice").value) : undefined,
    stockQuantity: Number($("stockQuantity").value),
    unit: $("unit").value,
    category: $("category").value,
    image: $("image").value,
    rating: Number($("rating").value),
    reviewCount: Number($("reviewCount").value),
    prime: $("prime").checked,
    description: $("description").value,
    delivery: $("delivery").value,
    supplierId: $("supplierId").value.trim() || undefined,
    inStock: Number($("stockQuantity").value) > 0,
    published: $("published").checked,
    details: readProductInfo(),
  };

  setLoading(true);
  try {
    if (editingId) {
      await api(`/${editingId}`, { method: "PUT", body: JSON.stringify(body) });
      toast("Product updated — live on shop");
    } else {
      await api("", { method: "POST", body: JSON.stringify(body) });
      toast("Product created — live on shop");
    }
    closeDrawer();
    resetForm();
    await loadProducts(false);
  } catch (err) {
    toast(err.message, true);
  } finally {
    setLoading(false);
  }
});

$("supplierLogo")?.addEventListener("input", updateSupplierLogoPreview);
$("uploadSupplierLogoBtn")?.addEventListener("click", async () => {
  const file = $("supplierLogoFile")?.files?.[0];
  await uploadImageFile(file, {
    folder: "suppliers",
    urlInputId: "supplierLogo",
    previewFn: updateSupplierLogoPreview,
  });
  if ($("supplierLogoFile")) $("supplierLogoFile").value = "";
});
$("resetSupplierFormBtn")?.addEventListener("click", resetSupplierForm);
$("deleteSupplierBtn")?.addEventListener("click", () => {
  if (!editingSupplierId) return;
  const s = suppliers.find((x) => x.id === editingSupplierId);
  confirmDialog(
    "Delete supplier",
    `Delete "${s?.businessName || editingSupplierId}"? This cannot be undone.`,
    async () => {
      closeConfirm();
      setLoading(true);
      try {
        await suppliersApi(`/${encodeURIComponent(editingSupplierId)}`, { method: "DELETE" });
        toast("Supplier deleted");
        closeSupplierDrawer();
        resetSupplierForm();
        await loadSuppliers();
        renderSuppliers();
        updateNavBadges();
      } catch (e) {
        toast(e.message, true);
      } finally {
        setLoading(false);
      }
    }
  );
});
$("supplierForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const body = {
    businessName: $("supplierBusinessName").value,
    contactName: $("supplierContactName").value,
    email: $("supplierEmail").value,
    phone: $("supplierPhone").value,
    location: $("supplierLocation").value,
    description: $("supplierDescription").value,
    status: $("supplierStatus").value,
    commissionRate: Number($("supplierCommission").value),
    notes: $("supplierNotes").value,
    logo: $("supplierLogo").value.trim() || undefined,
  };
  setLoading(true);
  try {
    if (editingSupplierId) {
      await suppliersApi(`/${encodeURIComponent(editingSupplierId)}`, {
        method: "PUT",
        body: JSON.stringify(body),
      });
      toast("Supplier updated");
    } else {
      await suppliersApi("", { method: "POST", body: JSON.stringify(body) });
      toast("Supplier created");
    }
    closeSupplierDrawer();
    resetSupplierForm();
    await loadSuppliers();
    renderSuppliers();
    updateNavBadges();
  } catch (err) {
    toast(err.message, true);
  } finally {
    setLoading(false);
  }
});

$("resetPackagingFormBtn")?.addEventListener("click", resetPackagingForm);
$("deletePackagingBtn")?.addEventListener("click", () => {
  if (!editingPackagingId) return;
  const m = packagingMaterials.find((x) => x.id === editingPackagingId);
  confirmDialog(
    "Delete packaging",
    `Delete "${m?.name || editingPackagingId}"? This cannot be undone.`,
    async () => {
      closeConfirm();
      setLoading(true);
      try {
        await packagingApi(`/${encodeURIComponent(editingPackagingId)}`, { method: "DELETE" });
        toast("Packaging material deleted");
        closePackagingDrawer();
        resetPackagingForm();
        await loadPackaging();
        renderPackaging();
        updateNavBadges();
      } catch (e) {
        toast(e.message, true);
      } finally {
        setLoading(false);
      }
    }
  );
});
$("packagingForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const body = {
    name: $("packagingName").value.trim(),
    type: $("packagingType").value,
    sku: $("packagingSku").value.trim(),
    stockQuantity: Number($("packagingStock").value),
    reorderLevel: Number($("packagingReorder").value),
    unitCost: Number($("packagingUnitCost").value),
    unit: $("packagingUnit").value.trim() || "each",
    notes: $("packagingNotes").value.trim(),
    active: $("packagingActive").checked,
  };
  setLoading(true);
  try {
    if (editingPackagingId) {
      await packagingApi(`/${encodeURIComponent(editingPackagingId)}`, {
        method: "PUT",
        body: JSON.stringify(body),
      });
      toast("Packaging material updated");
    } else {
      await packagingApi("", { method: "POST", body: JSON.stringify(body) });
      toast("Packaging material created");
    }
    closePackagingDrawer();
    resetPackagingForm();
    await loadPackaging();
    renderPackaging();
    updateNavBadges();
  } catch (err) {
    toast(err.message, true);
  } finally {
    setLoading(false);
  }
});

$("heroImage").addEventListener("input", updateHeroPreview);
$("uploadHeroImageBtn").addEventListener("click", async () => {
  const file = $("heroImageFile").files?.[0];
  await uploadImageFile(file, {
    folder: "hero",
    urlInputId: "heroImage",
    previewFn: updateHeroPreview,
  });
  $("heroImageFile").value = "";
});
$("resetHeroFormBtn").addEventListener("click", resetHeroForm);
$("heroPlacement").addEventListener("change", () => {
  const placement = $("heroPlacement").value;
  $("heroDrawerSubtitle").textContent =
    placement === "exports"
      ? "Shown on the exports page carousel"
      : placement === "kitchen"
        ? "Shown on Kitchen Ware home (mobile app)"
        : placement === "cosmetics"
          ? "Shown on the Cosmetics shop home (website)"
        : placement === "pharmacy"
          ? "Shown on Pharmacy home (mobile app)"
        : placement === "onboarding"
          ? "Shown on first-launch onboarding (mobile app)"
          : "Shown on the homepage carousel";
  $("heroSortOrder").value = heroSlides.filter(
    (s) => s.active !== false && heroPlacementOf(s.id) === placement
  ).length;
  if (placement === "exports") {
    $("heroCta").value = "Browse export produce";
    $("heroCtaHref").value = "/category/export-fresh-produce";
  } else if (placement === "kitchen") {
    $("heroCta").value = "Shop cookware";
    $("heroCtaHref").value = "/kitchen/aisle/cookware";
  } else if (placement === "cosmetics") {
    $("heroCta").value = "Shop now";
    $("heroCtaHref").value = "/cosmetics/products";
  } else if (placement === "pharmacy") {
    $("heroCta").value = "Shop pharmacy";
    $("heroCtaHref").value = "/pharmacy/shop";
  } else if (placement === "onboarding") {
    $("heroCta").value = "Continue";
    $("heroCtaHref").value = "/home";
    $("heroBadge").value = $("heroBadge").value || "Fresh produce";
  } else {
    $("heroCta").value = "Shop now";
    $("heroCtaHref").value = "/categories";
  }
});

$("deleteHeroBtn").addEventListener("click", () => {
  if (!editingHeroId) return;
  deleteHeroSlide(editingHeroId);
});

$("heroForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const placement = $("heroPlacement").value;
  let slideId = $("heroId").value.trim();
  if (!editingHeroId && placement === "exports" && !slideId.startsWith("export-")) {
    slideId = `export-${slideId || `hero-${Date.now()}`}`;
  }
  if (!editingHeroId && placement === "kitchen" && !slideId.startsWith("kitchen-")) {
    slideId = `kitchen-${slideId || `hero-${Date.now()}`}`;
  }
  if (!editingHeroId && placement === "cosmetics" && !slideId.startsWith("cosmetics-")) {
    slideId = `cosmetics-${slideId || `hero-${Date.now()}`}`;
  }
  if (!editingHeroId && placement === "pharmacy" && !slideId.startsWith("pharmacy-")) {
    slideId = `pharmacy-${slideId || `hero-${Date.now()}`}`;
  }
  if (!editingHeroId && placement === "onboarding" && !slideId.startsWith("onboarding-")) {
    slideId = `onboarding-${slideId || `${Date.now()}`}`;
  }
  const body = {
    id: slideId || undefined,
    sortOrder: Number($("heroSortOrder").value),
    image: $("heroImage").value.trim(),
    badge: $("heroBadge").value.trim(),
    title: $("heroTitle").value.trim(),
    subtitle: $("heroSubtitle").value.trim(),
    cta: $("heroCta").value.trim(),
    ctaHref: $("heroCtaHref").value.trim(),
    cta2: $("heroCta2").value.trim() || undefined,
    cta2Href: $("heroCta2Href").value.trim() || undefined,
    active: $("heroActive").checked,
  };
  setLoading(true);
  try {
    if (editingHeroId) {
      await heroApi(`/${editingHeroId}`, { method: "PUT", body: JSON.stringify(body) });
      toast("Hero slide updated — refresh the shop / app");
    } else {
      await heroApi("", { method: "POST", body: JSON.stringify(body) });
      toast("Hero slide created");
    }
    closeHeroDrawer();
    resetHeroForm();
    await loadHeroSlides();
    renderHeroSlides();
    window.location.assign(`${SHOP}${heroPlacementPreviewPath(placement)}`);
  } catch (err) {
    toast(err.message, true);
  } finally {
    setLoading(false);
  }
});

$("kitchenCollageForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  await saveKitchenCollage();
});
$("kitchenCollageResetBtn")?.addEventListener("click", () => {
  confirmDialog(
    "Reset kitchen collage",
    "Replace current collage text and images with the default inspiration set?",
    async () => {
      closeConfirm();
      await resetKitchenCollageDefaults();
    }
  );
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    closeDrawer();
    closeHeroDrawer();
    closeNotificationDrawer();
    closeSupplierDrawer();
    closePackagingDrawer();
    closeOrderDrawer();
    closeConfirm();
  }
});

(async () => {
  setLoading(true);
  await detectShopUrl();
  const session = await fetch("/api/admin/session").catch(() => null);
  if (!session?.ok) {
    window.location.replace(`${SHOP}/login?next=admin`);
    return;
  }
  const logout = document.createElement("button");
  logout.type = "button";
  logout.className = "btn btn-secondary";
  logout.textContent = "Sign out of admin";
  logout.style.cssText = "position:fixed;bottom:16px;left:16px;z-index:1000";
  logout.addEventListener("click", async () => {
    await fetch("/api/admin/session", { method: "DELETE" });
    window.location.replace(SHOP);
  });
  document.body.append(logout);
  const pathView = location.pathname.replace(/\/+$/, "");
  if (pathView === "/admin/integrations") {
    switchView("integrations");
  }
  try {
    await loadCategories().catch(() => {
      showError(
        "Products API is OK. To save category banner images, run server/supabase/categories.sql in Supabase, then: cd server && npm run seed:categories"
      );
    });
    await loadHeroSlides().catch(() => {
      showError(
        "Hero slides use defaults until you run server/supabase/hero-slides.sql, then: cd server && npm run seed:hero"
      );
    });
    await loadNotifications().catch(() => {});
    await loadOrders().catch(() => {
      showError(
        (document.getElementById("errorBanner").textContent || "") +
          " Orders need server/supabase/orders.sql in Supabase SQL Editor."
      );
    });
    seedOrderAlertBaseline();
    startOrderPolling();
    updateOrderMuteButton();
    await loadSuppliers().catch(() => {
      showError(
        (document.getElementById("errorBanner").textContent || "") +
          " Suppliers need server/supabase/suppliers.sql in Supabase SQL Editor."
      );
    });
    await loadPackaging().catch(() => {
      showError(
        (document.getElementById("errorBanner").textContent || "") +
          " Packaging needs server/supabase/packaging.sql in Supabase SQL Editor."
      );
    });
    await loadProducts(false);
    cacheOrderedProducts()
      .then(() => {
        if (currentView === "dashboard") renderDashboard();
        if (currentView === "analytics") renderAnalytics();
      })
      .catch(() => {});
  } catch (e) {
    showError(describeLoadError(e));
  } finally {
    setLoading(false);
  }
})();

async function loadSupportThreads() {
  const tbody = $("supportThreadsTable");
  const empty = $("supportThreadsEmpty");
  if (!tbody) return;
  tbody.innerHTML = `<tr><td colspan="5">Loading…</td></tr>`;
  const res = await fetch("/api/support/admin/threads", { credentials: "include" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Failed to load support threads");
  const threads = data.threads || [];
  if (empty) empty.style.display = threads.length ? "none" : "";
  if (!threads.length) {
    tbody.innerHTML = "";
    return;
  }
  tbody.innerHTML = threads
    .map(
      (t) => `<tr>
      <td>${escapeHtml(new Date(t.updatedAt || t.createdAt).toLocaleString())}</td>
      <td>${escapeHtml(t.subject || "—")}</td>
      <td class="mono">${escapeHtml((t.orderId || "—").toString().slice(0, 8))}</td>
      <td class="mono">${escapeHtml((t.userId || "—").toString().slice(0, 8))}</td>
      <td>${escapeHtml(t.status || "open")}</td>
    </tr>`
    )
    .join("");
}

$("refreshSupportThreads")?.addEventListener("click", () => {
  loadSupportThreads().catch((err) => toast(err.message, true));
});

function medconnectStatusBadge(status) {
  const certified = status === "certified";
  const cls = certified ? "badge-ok" : status === "revoked" ? "badge-out" : "badge-low";
  return `<span class="badge ${cls}">${escapeHtml(status || "pending")}</span>`;
}

function medconnectCertButton(kind, id, status) {
  const next = status === "certified" ? "revoked" : "certified";
  const label = status === "certified" ? "Revoke" : "Certify";
  return `<button type="button" class="btn btn-secondary btn-sm" data-medconnect-cert="${kind}" data-id="${escapeHtml(id)}" data-status="${next}">${label}</button>`;
}

async function loadMedConnectOnboarding() {
  const [clinicians, pharmacies] = await Promise.all([
    fetchJson("/api/medconnect/onboarding/clinicians"),
    fetchJson("/api/medconnect/onboarding/pharmacies"),
  ]);
  const clinicianRows = $("medconnectClinicianRows");
  const pharmacyRows = $("medconnectPharmacyRows");
  if (clinicianRows) {
    const rows = clinicians.clinicians || [];
    clinicianRows.innerHTML = rows.length
      ? rows
          .map(
            (row) => `<tr>
              <td>${escapeHtml(row.full_name)}</td>
              <td>${escapeHtml(row.phone)}</td>
              <td class="mono">${escapeHtml(row.licence_number)}</td>
              <td>${medconnectStatusBadge(row.status)}</td>
              <td>${medconnectCertButton("clinicians", row.id, row.status)}</td>
            </tr>`
          )
          .join("")
      : `<tr><td colspan="5">No clinicians yet. Add one, then certify them.</td></tr>`;
  }
  if (pharmacyRows) {
    const rows = pharmacies.pharmacies || [];
    pharmacyRows.innerHTML = rows.length
      ? rows
          .map(
            (row) => `<tr>
              <td>${escapeHtml(row.name)}</td>
              <td>${escapeHtml(row.address_line)}</td>
              <td class="mono">${Number(row.latitude).toFixed(5)}, ${Number(row.longitude).toFixed(5)}</td>
              <td>${medconnectStatusBadge(row.status)}</td>
              <td>${medconnectCertButton("pharmacies", row.id, row.status)}</td>
            </tr>`
          )
          .join("")
      : `<tr><td colspan="5">No pharmacies yet. Add one with a location, then certify it.</td></tr>`;
  }
}

$("medconnectClinicianForm")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await fetchJson("/api/medconnect/onboarding/clinicians", {
      method: "POST",
      body: JSON.stringify({
        fullName: $("medconnectClinicianName").value,
        phone: $("medconnectClinicianPhone").value,
        licenceNumber: $("medconnectClinicianLicence").value,
      }),
    });
    event.target.reset();
    toast("Clinician added. Certify them before they can prescribe.");
    await loadMedConnectOnboarding();
  } catch (error) {
    toast(error.message, true);
  }
});

$("medconnectPharmacyForm")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await fetchJson("/api/medconnect/onboarding/pharmacies", {
      method: "POST",
      body: JSON.stringify({
        name: $("medconnectPharmacyName").value,
        licenceNumber: $("medconnectPharmacyLicence").value,
        addressLine: $("medconnectPharmacyAddress").value,
        latitude: $("medconnectPharmacyLat").value,
        longitude: $("medconnectPharmacyLng").value,
      }),
    });
    event.target.reset();
    toast("Pharmacy added. Certify it before location can find it.");
    await loadMedConnectOnboarding();
  } catch (error) {
    toast(error.message, true);
  }
});

$("medconnectUseLocation")?.addEventListener("click", () => {
  if (!navigator.geolocation) {
    toast("This browser cannot read a location.", true);
    return;
  }
  navigator.geolocation.getCurrentPosition(
    (position) => {
      $("medconnectPharmacyLat").value = position.coords.latitude.toFixed(6);
      $("medconnectPharmacyLng").value = position.coords.longitude.toFixed(6);
      toast("Location set. Save the pharmacy, then certify it.");
    },
    () => toast("Location was not allowed. Enter the coordinates.", true),
    { enableHighAccuracy: true, timeout: 12000 }
  );
});

document.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-medconnect-cert]");
  if (!button) return;
  try {
    await fetchJson(`/api/medconnect/onboarding/${button.dataset.medconnectCert}/${button.dataset.id}`, {
      method: "PATCH",
      body: JSON.stringify({ status: button.dataset.status }),
    });
    await loadMedConnectOnboarding();
  } catch (error) {
    toast(error.message, true);
  }
});
