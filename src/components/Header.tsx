import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useAuth } from "../context/AuthContext";
import { useCart } from "../context/CartContext";
import { useProducts } from "../context/ProductsContext";
import { LanguageSwitcher } from "./LanguageSwitcher";
import { CurrencySwitcher } from "./CurrencySwitcher";
import { useCategoryName, useKitchenAisleTitle } from "../i18n/useLocalizedProduct";
import { BrandLogo } from "./BrandLogo";
import { AccountMenu } from "./AccountMenu";
import { EXPORT_CATEGORY_ID, isExportOnlyCart } from "../utils/exportOrder";
import { kitchenVisibleAisles } from "../data/kitchenWare";
import { COSMETICS_AISLES } from "../data/cosmetics";
import { PHARMACY_AISLES } from "../data/pharmacy";
import { kitchenAislePath } from "../utils/kitchenMode";
import { cosmeticsAislePath } from "../utils/cosmeticsMode";
import { pharmacyAislePath } from "../utils/pharmacyMode";
import { shopModeForPath, SPECIALTY_SHOP_CATEGORY_IDS } from "../utils/shopMode";
import { DELIVERY_COUNTRIES, useDeliveryCountry } from "../hooks/useDeliveryCountry";
import { CountryFlag } from "./CountryFlag";

function DeliverToPicker({ visible }: { visible: boolean }) {
  const { t, i18n } = useTranslation();
  const { code, name, countryName, chooseCountry } = useDeliveryCountry();
  const options = [...DELIVERY_COUNTRIES]
    .map((c) => ({ c, label: countryName(c) }))
    .sort((a, b) => a.label.localeCompare(b.label, i18n.language));
  return (
    <label
      className={`site-header-deliver relative flex-col items-end px-3 py-2 rounded-xl hover:bg-muted transition-colors text-right cursor-pointer ${
        visible ? "hidden xl:flex" : "hidden"
      }`}
    >
      <span className="text-[10px] text-text-muted uppercase tracking-wide">
        {t("header.deliverTo")}
      </span>
      <span className="flex items-center gap-1.5 text-xs font-semibold">
        <CountryFlag code={code} size={18} />
        {name}
      </span>
      <span className="sr-only">{t("header.locationUseHint")}</span>
      <select
        aria-label={`${t("header.deliverTo")}. ${t("header.locationUseHint")}`}
        className="absolute inset-0 opacity-0 cursor-pointer"
        value={code}
        onChange={(e) => chooseCountry(e.target.value)}
      >
        {options.map(({ c, label }) => (
          <option key={c} value={c}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
}

function NavCategoryLink({ id, icon }: { id: string; icon: string }) {
  const location = useLocation();
  const name = useCategoryName(id);
  const active = location.pathname === `/category/${id}`;
  return (
    <Link
      to={`/category/${id}`}
      className={`site-header-chip${active ? " is-active" : ""}`}
    >
      {icon} {name}
    </Link>
  );
}

function KitchenAisleOption({ id }: { id: string }) {
  const title = useKitchenAisleTitle(id);
  return <option value={id}>{title}</option>;
}

function KitchenAisleChip({ id, icon }: { id: string; icon: string }) {
  const location = useLocation();
  const title = useKitchenAisleTitle(id);
  const href = kitchenAislePath(id);
  return (
    <Link
      to={href}
      className={chipClass(location.pathname === href)}
    >
      {icon} {title}
    </Link>
  );
}

function CosmeticsAisleChip({ id, icon }: { id: string; icon: string }) {
  const { t } = useTranslation();
  const location = useLocation();
  const fallback = COSMETICS_AISLES.find((a) => a.id === id)?.title;
  const href = cosmeticsAislePath(id);
  return (
    <Link to={href} className={chipClass(location.pathname === href)}>
      {icon} {t(`cosmetics.aisles.${id}`, { defaultValue: fallback })}
    </Link>
  );
}

function chipClass(active: boolean) {
  return `site-header-chip${active ? " is-active" : ""}`;
}

export function Header() {
  const { t } = useTranslation();
  const { categories, getProductCountByCategory } = useProducts();
  const counts = getProductCountByCategory();
  const freshCategories = categories.filter(
    (c) =>
      !SPECIALTY_SHOP_CATEGORY_IDS.has(c.id) &&
      c.id !== EXPORT_CATEGORY_ID &&
      (counts[c.id] ?? 0) > 0
  );
  const [search, setSearch] = useState("");
  const { user } = useAuth();
  const { itemCount, openBasket, basketOpen, items } = useCart();
  const navigate = useNavigate();
  const location = useLocation();
  const shopMode = shopModeForPath(location.pathname);
  const kitchenMode = shopMode === "kitchen";
  const cosmeticsMode = shopMode === "cosmetics";
  const pharmacyMode = shopMode === "pharmacy";
  const shopHome = kitchenMode ? "/kitchen" : cosmeticsMode ? "/cosmetics" : pharmacyMode ? "/pharmacy" : "/";
  const headerRef = useRef<HTMLElement>(null);
  const [spacerHeight, setSpacerHeight] = useState(120);
  const [scrolled, setScrolled] = useState(false);
  const [compact, setCompact] = useState(false);
  const [scrollProgress, setScrollProgress] = useState(0);
  const settleUntilRef = useRef(0);

  const openCartOrExport = () => {
    if (isExportOnlyCart(items)) {
      navigate("/exports/confirmation");
      return;
    }
    openBasket();
  };

  const [searchShop, setSearchShop] = useState(shopMode);
  if (searchShop !== shopMode) {
    setSearchShop(shopMode);
    setSearch("");
  }

  useEffect(() => {
    const el = headerRef.current;
    if (!el) return;

    // The spacer keeps the resting (top-of-page) height so content never
    // jumps while the header shrinks/grows; sticky offsets use the live height.
    const update = () => {
      const h = Math.ceil(el.getBoundingClientRect().height);
      document.documentElement.style.setProperty("--site-header-height", `${h}px`);
      const settled = performance.now() >= settleUntilRef.current;
      if (!compact && !scrolled && settled) setSpacerHeight(h);
    };

    update();
    const settleTimer = window.setTimeout(
      update,
      Math.max(0, settleUntilRef.current - performance.now()) + 20
    );
    const ro = new ResizeObserver(update);
    ro.observe(el);
    window.addEventListener("resize", update);
    return () => {
      window.clearTimeout(settleTimer);
      ro.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [categories.length, user, itemCount, scrolled, compact, shopMode]);

  useEffect(() => {
    let ticking = false;

    const onScroll = () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => {
        const y = window.scrollY;
        setScrolled(y > 12);
        // Hysteresis: collapse past 72px, only expand again near the very top.
        setCompact((prev) => {
          const next = prev ? y > 24 : y > 72;
          if (next !== prev) settleUntilRef.current = performance.now() + 450;
          return next;
        });
        const max = document.documentElement.scrollHeight - window.innerHeight;
        setScrollProgress(max > 0 ? Math.min(1, y / max) : 0);
        ticking = false;
      });
    };

    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (search.trim()) {
      const base = shopMode === "fresh" ? "/search" : `${shopHome}/search`;
      navigate(`${base}?q=${encodeURIComponent(search.trim())}`);
    }
  };

  return (
    <>
      <header
        ref={headerRef}
        className={`site-header border-b border-border${scrolled ? " site-header--scrolled" : ""}${compact ? " site-header--compact" : ""} site-header--${shopMode}`}
      >
        <div className="site-header-progress" aria-hidden>
          <div
            className="site-header-progress-bar"
            style={{ transform: `scaleX(${scrollProgress})` }}
          />
        </div>

        <div className="page-container w-full relative">
          {/* Always-visible shop switcher — Fresh / Kitchen / Cosmetics / Pharmacy */}
          <div
            className="site-shop-switcher"
            role="navigation"
            aria-label={t("header.shopSwitcherLabel")}
          >
            <p className="site-shop-switcher-label">
              {t("header.shopSwitcherLabel")}
            </p>
            <div className="site-shop-switcher-track" role="tablist">
              <Link
                to="/"
                role="tab"
                aria-selected={shopMode === "fresh"}
                className={`site-shop-switch${shopMode === "fresh" ? " is-active" : ""}`}
              >
                <span className="site-shop-switch-icon" aria-hidden>
                  🥬
                </span>
                <span className="site-shop-switch-copy">
                  <strong>{t("header.shopFresh")}</strong>
                  <span>{t("header.shopFreshHint")}</span>
                </span>
              </Link>
              <Link
                to="/kitchen"
                role="tab"
                aria-selected={kitchenMode}
                className={`site-shop-switch${kitchenMode ? " is-active" : ""}`}
              >
                <span className="site-shop-switch-icon" aria-hidden>
                  🍳
                </span>
                <span className="site-shop-switch-copy">
                  <strong>{t("header.shopKitchen")}</strong>
                  <span>{t("header.shopKitchenHint")}</span>
                </span>
              </Link>
              <Link
                to="/cosmetics"
                role="tab"
                aria-selected={cosmeticsMode}
                className={`site-shop-switch${cosmeticsMode ? " is-active" : ""}`}
              >
                <span className="site-shop-switch-icon" aria-hidden>
                  💄
                </span>
                <span className="site-shop-switch-copy">
                  <strong>{t("header.shopCosmetics")}</strong>
                  <span>{t("header.shopCosmeticsHint")}</span>
                </span>
              </Link>
              <Link
                to="/pharmacy"
                role="tab"
                aria-selected={pharmacyMode}
                className={`site-shop-switch${pharmacyMode ? " is-active" : ""}`}
              >
                <span className="site-shop-switch-icon" aria-hidden>
                  💊
                </span>
                <span className="site-shop-switch-copy">
                  <strong>{t("header.shopPharmacy")}</strong>
                  <span>{t("header.shopPharmacyHint")}</span>
                </span>
              </Link>
            </div>
          </div>

          <div className="site-header-row flex flex-wrap items-center gap-2 sm:gap-3 lg:gap-4 py-3 sm:py-4 w-full">
            <Link
              to={shopHome}
              className="site-header-brand flex-shrink-0 min-w-0 order-1"
            >
              <BrandLogo
                variant="horizontal"
                className="site-header-brand-icon md:hidden h-8 max-w-[150px]"
              />
              <BrandLogo variant="icon" className="site-header-brand-mark" />
              <BrandLogo
                variant="horizontal"
                className="site-header-brand-full hidden md:block h-9 sm:h-10 md:h-11 max-w-[min(220px,48vw)]"
              />
              <span className="site-header-shop-badge">
                {kitchenMode
                  ? t("header.shopKitchen")
                  : cosmeticsMode
                    ? t("header.shopCosmetics")
                    : pharmacyMode
                      ? t("header.shopPharmacy")
                      : t("header.shopFresh")}
              </span>
            </Link>

            <form
              onSubmit={handleSearch}
              className="site-header-search-form flex-1 min-w-0 w-full order-3 md:order-2"
            >
              <div className="site-header-search flex w-full rounded-xl sm:rounded-2xl bg-muted border border-border overflow-hidden focus-within:border-accent/50 focus-within:ring-2 focus-within:ring-accent/20 transition-all">
                {kitchenMode ? (
                  <select
                    className="hidden lg:block bg-transparent text-text-muted text-xs px-3 py-2.5 sm:py-3 border-r border-border outline-none cursor-pointer hover:text-text w-[110px] xl:w-[160px] flex-shrink-0"
                    defaultValue="all"
                    key="kitchen-aisle-select"
                    onChange={(e) => {
                      if (e.target.value === "all") navigate("/kitchen/products");
                      else navigate(kitchenAislePath(e.target.value));
                    }}
                  >
                    <option value="all">{t("kitchen.home.allCategories")}</option>
                    {kitchenVisibleAisles().map((aisle) => (
                      <KitchenAisleOption key={aisle.id} id={aisle.id} />
                    ))}
                  </select>
                ) : pharmacyMode ? (
                  <select
                    className="hidden lg:block bg-transparent text-text-muted text-xs px-3 py-2.5 sm:py-3 border-r border-border outline-none cursor-pointer hover:text-text w-[110px] xl:w-[160px] flex-shrink-0"
                    defaultValue="all"
                    key="pharmacy-aisle-select"
                    onChange={(e) => {
                      if (e.target.value === "all") navigate("/pharmacy/products");
                      else navigate(pharmacyAislePath(e.target.value));
                    }}
                  >
                    <option value="all">{t("pharmacy.navAll")}</option>
                    {PHARMACY_AISLES.map((aisle) => (
                      <option key={aisle.id} value={aisle.id}>
                        {t(`pharmacy.aisles.${aisle.id}`, { defaultValue: aisle.title })}
                      </option>
                    ))}
                  </select>
                ) : cosmeticsMode ? (
                  <select
                    className="hidden lg:block bg-transparent text-text-muted text-xs px-3 py-2.5 sm:py-3 border-r border-border outline-none cursor-pointer hover:text-text w-[110px] xl:w-[160px] flex-shrink-0"
                    defaultValue="all"
                    key="cosmetics-aisle-select"
                    onChange={(e) => {
                      if (e.target.value === "all") navigate("/cosmetics/products");
                      else navigate(cosmeticsAislePath(e.target.value));
                    }}
                  >
                    <option value="all">{t("cosmetics.navAll")}</option>
                    {COSMETICS_AISLES.map((aisle) => (
                      <option key={aisle.id} value={aisle.id}>
                        {t(`cosmetics.aisles.${aisle.id}`, { defaultValue: aisle.title })}
                      </option>
                    ))}
                  </select>
                ) : (
                  <select
                    className="hidden lg:block bg-transparent text-text-muted text-xs px-3 py-2.5 sm:py-3 border-r border-border outline-none cursor-pointer hover:text-text w-[110px] xl:w-[140px] flex-shrink-0"
                    defaultValue="all"
                    key="fresh-category-select"
                    onChange={(e) => {
                      if (e.target.value !== "all") {
                        navigate(`/category/${e.target.value}`);
                      }
                    }}
                  >
                    <option value="all">{t("header.allProduce")}</option>
                    {freshCategories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {t(`categories.names.${c.id}`)}
                      </option>
                    ))}
                  </select>
                )}
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={
                    kitchenMode
                      ? t("header.kitchenSearchPlaceholder")
                      : cosmeticsMode
                        ? t("header.cosmeticsSearchPlaceholder")
                        : pharmacyMode
                          ? t("header.pharmacySearchPlaceholder")
                          : t("header.searchPlaceholder")
                  }
                  className="flex-1 min-w-0 px-3 sm:px-4 py-2.5 sm:py-3 text-base sm:text-sm bg-transparent outline-none placeholder:text-text-muted/70"
                />
                <button
                  type="submit"
                  className="px-3 sm:px-5 bg-accent hover:bg-accent-hover text-white transition-colors flex-shrink-0 min-w-[44px] sm:min-w-[48px]"
                  aria-label={t("common.search")}
                >
                  <svg
                    className="w-5 h-5 mx-auto"
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
                    />
                  </svg>
                </button>
              </div>
            </form>

            <div className="site-header-actions flex items-center gap-1 sm:gap-1.5 md:gap-2 flex-shrink-0 order-2 md:order-3 ml-auto md:ml-0">
              <CurrencySwitcher />
              <LanguageSwitcher />

              <DeliverToPicker visible={!compact} />

              <AccountMenu />

              <Link
                to={user ? "/orders" : "/login"}
                state={user ? undefined : { from: "/orders" }}
                className="hidden lg:flex flex-col items-start px-2 py-2 rounded-xl hover:bg-muted transition-colors min-h-[44px] justify-center"
              >
                <span className="text-[10px] text-text-muted leading-tight">
                  {t("accountMenu.returns")}
                </span>
                <span className="text-xs sm:text-sm font-semibold text-text leading-tight">
                  {t("accountMenu.orders")}
                </span>
              </Link>

              <button
                type="button"
                className={`header-basket-btn header-basket-btn--desktop${basketOpen ? " is-active" : ""}`}
                aria-label={t("header.basket")}
                onClick={() => openCartOrExport()}
              >
                <span className="header-basket-icon" aria-hidden>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor">
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M16 11V7a4 4 0 00-8 0v4M5 9h14l1 12H4L5 9z"
                    />
                  </svg>
                </span>
                <span className="header-basket-label">{t("header.basket")}</span>
                {itemCount > 0 && (
                  <span className="header-basket-badge">
                    {itemCount > 99 ? "99+" : itemCount}
                  </span>
                )}
              </button>
            </div>
          </div>

          {/* Category strip — only the active shop */}
          <nav
            className="site-header-nav horizontal-scroll flex items-center gap-2 pb-3 sm:pb-4 scrollbar-hide -mx-1 px-1"
            aria-label={
              kitchenMode
                ? t("kitchen.home.navLabel")
                : cosmeticsMode
                  ? t("cosmetics.navLabel")
                  : pharmacyMode
                    ? t("pharmacy.navLabel")
                    : t("nav.categoriesLabel")
            }
          >
            {pharmacyMode ? (
              <>
                <span className="site-header-nav-scope" aria-hidden>
                  {t("header.shopPharmacy")}
                </span>
                <Link to="/pharmacy" className={chipClass(location.pathname === "/pharmacy")}>
                  {t("kitchen.home.feedBest")}
                </Link>
                <Link
                  to="/pharmacy/categories"
                  className={chipClass(location.pathname === "/pharmacy/categories")}
                >
                  {t("pharmacy.navCategories")}
                </Link>
                <Link
                  to="/pharmacy/products"
                  className={chipClass(
                    location.pathname === "/pharmacy/products" && !location.search.includes("sale=1")
                  )}
                >
                  {t("pharmacy.navAll")}
                </Link>
                <Link
                  to="/pharmacy/products?sale=1"
                  className={chipClass(
                    location.pathname === "/pharmacy/products" && location.search.includes("sale=1")
                  )}
                >
                  {t("kitchen.home.feedOffers")}
                </Link>
                <Link
                  to="/pharmacy/medconnect"
                  className={chipClass(location.pathname === "/pharmacy/medconnect")}
                >
                  {t("pharmacy.medconnect.nav")}
                </Link>
                {PHARMACY_AISLES.map((aisle) => (
                  <Link
                    key={aisle.id}
                    to={pharmacyAislePath(aisle.id)}
                    className={chipClass(location.pathname === pharmacyAislePath(aisle.id))}
                  >
                    {aisle.icon} {t(`pharmacy.aisles.${aisle.id}`, { defaultValue: aisle.title })}
                  </Link>
                ))}
              </>
            ) : cosmeticsMode ? (
              <>
                <span className="site-header-nav-scope" aria-hidden>
                  {t("header.shopCosmetics")}
                </span>
                <Link
                  to="/cosmetics"
                  className={chipClass(location.pathname === "/cosmetics")}
                >
                  {t("kitchen.home.feedBest")}
                </Link>
                <Link
                  to="/cosmetics/categories"
                  className={chipClass(location.pathname === "/cosmetics/categories")}
                >
                  {t("cosmetics.navCategories")}
                </Link>
                <Link
                  to="/cosmetics/products"
                  className={chipClass(
                    location.pathname === "/cosmetics/products" &&
                      !location.search.includes("sale=1")
                  )}
                >
                  {t("cosmetics.navAll")}
                </Link>
                <Link
                  to="/cosmetics/products?sale=1"
                  className={chipClass(
                    location.pathname === "/cosmetics/products" &&
                      location.search.includes("sale=1")
                  )}
                >
                  {t("kitchen.home.feedOffers")}
                </Link>
                {COSMETICS_AISLES.map((aisle) => (
                  <CosmeticsAisleChip key={aisle.id} id={aisle.id} icon={aisle.icon} />
                ))}
              </>
            ) : kitchenMode ? (
              <>
                <span className="site-header-nav-scope" aria-hidden>
                  {t("header.shopKitchen")}
                </span>
                <Link
                  to="/kitchen"
                  className={chipClass(location.pathname === "/kitchen")}
                >
                  {t("kitchen.home.feedBest")}
                </Link>
                <Link
                  to="/kitchen/categories"
                  className={chipClass(
                    location.pathname === "/kitchen/categories"
                  )}
                >
                  {t("kitchen.navCategories")}
                </Link>
                <Link
                  to="/kitchen/products"
                  className={chipClass(
                    location.pathname === "/kitchen/products" &&
                      !location.search.includes("sale=1")
                  )}
                >
                  {t("kitchen.navAll")}
                </Link>
                <Link
                  to="/kitchen/products?sale=1"
                  className={chipClass(
                    location.pathname === "/kitchen/products" &&
                      location.search.includes("sale=1")
                  )}
                >
                  {t("kitchen.home.feedOffers")}
                </Link>
                {kitchenVisibleAisles().map((aisle) => (
                  <KitchenAisleChip
                    key={aisle.id}
                    id={aisle.id}
                    icon={aisle.icon}
                  />
                ))}
              </>
            ) : (
              <>
                <span className="site-header-nav-scope" aria-hidden>
                  {t("header.shopFresh")}
                </span>
                <Link
                  to="/categories"
                  className={chipClass(location.pathname === "/categories")}
                >
                  {t("nav.allCategories")}
                </Link>
                <Link
                  to="/products"
                  className={chipClass(
                    location.pathname === "/products" &&
                      !location.search.includes("sale=1")
                  )}
                >
                  {t("nav.allProducts")}
                </Link>
                <Link
                  to="/search?q=organic"
                  className={chipClass(
                    location.pathname === "/search" &&
                      location.search.includes("q=organic")
                  )}
                >
                  {t("nav.britishGrown")}
                </Link>
                <Link
                  to="/exports"
                  className={chipClass(location.pathname === "/exports")}
                >
                  ✈️ {t("nav.exports")}
                </Link>
                <Link
                  to="/products?sale=1"
                  className={chipClass(
                    location.pathname === "/products" &&
                      location.search.includes("sale=1")
                  )}
                >
                  {t("nav.seasonalDeals")}
                </Link>
                {freshCategories.map((c) => (
                  <NavCategoryLink key={c.id} id={c.id} icon={c.icon} />
                ))}
              </>
            )}
          </nav>
        </div>
      </header>
      <div
        className="site-header-spacer"
        style={{ height: spacerHeight }}
        aria-hidden
      />
    </>
  );
}
