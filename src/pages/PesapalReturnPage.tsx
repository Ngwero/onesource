import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { PageContainer } from "../components/PageContainer";
import { BrandLoader } from "../components/BrandLoader";
import { syncPesapalStatus } from "../api/client";

const OPEN = new Set(["pending", "unknown"]);

export function PesapalReturnPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const trackingId = params.get("OrderTrackingId") || params.get("orderTrackingId") || "";
  const merchantReference =
    params.get("OrderMerchantReference") || params.get("orderMerchantReference") || "";
  const [status, setStatus] = useState(trackingId ? "pending" : "failed");
  const [orderId, setOrderId] = useState<string | null>(merchantReference || null);
  const [error, setError] = useState<string | null>(
    trackingId ? null : t("checkout.pesapalStatusFailed")
  );

  useEffect(() => {
    if (!trackingId) return;
    let stopped = false;
    let timer = 0;

    const tick = async () => {
      try {
        const result = await syncPesapalStatus(trackingId, merchantReference || undefined);
        if (stopped) return;
        setStatus(result.status);
        if (result.orderId) setOrderId(result.orderId);
        setError(null);
        if (OPEN.has(result.status)) timer = window.setTimeout(tick, 4000);
      } catch (err) {
        if (stopped) return;
        setError(err instanceof Error ? err.message : t("checkout.pesapalStatusFailed"));
        timer = window.setTimeout(tick, 4000);
      }
    };

    void tick();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [merchantReference, t, trackingId]);

  const pending = status === "pending";
  const paid = status === "completed";
  const title = paid
    ? t("checkout.pesapalSuccessTitle")
    : pending
      ? t("checkout.pesapalPendingTitle")
      : t("checkout.pesapalFailedTitle");
  const subtitle = paid
    ? t("checkout.pesapalSuccessSubtitle")
    : pending
      ? t("checkout.pesapalPendingSubtitle")
      : t("checkout.pesapalFailedSubtitle");

  return (
    <PageContainer className="py-10 sm:py-14">
      <div className="max-w-lg mx-auto text-center">
        {pending ? (
          <div className="flex justify-center mb-6">
            <BrandLoader size={72} />
          </div>
        ) : (
          <div
            className={`w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-6 ${paid ? "bg-accent-light text-accent" : "bg-deal/10 text-deal"}`}
          >
            {paid ? "✓" : "!"}
          </div>
        )}
        <h1 className="text-2xl sm:text-3xl font-bold text-text">{title}</h1>
        <p className="text-text-muted mt-3 text-sm sm:text-base leading-relaxed">{subtitle}</p>
        {error && pending && (
          <p className="mt-4 text-sm text-deal" role="alert">
            {error}
          </p>
        )}
        {orderId && (
          <p className="mt-4 text-xs text-text-muted font-mono">
            {t("checkout.orderId")} {orderId.slice(0, 8)}…
          </p>
        )}
        <div className="flex flex-col sm:flex-row gap-3 mt-8 justify-center">
          {paid && orderId ? (
            <Link
              to={`/checkout/confirmation/${orderId}`}
              state={{ paymentMethod: "pesapal" }}
              className="btn-primary min-h-[48px] justify-center"
            >
              {t("orders.trackOrder")}
            </Link>
          ) : (
            <Link to="/cart" className="btn-primary min-h-[48px] justify-center">
              {t("checkout.backToCart")}
            </Link>
          )}
          <Link to="/" className="btn-secondary min-h-[48px] justify-center">
            {t("common.backToShop")}
          </Link>
        </div>
      </div>
    </PageContainer>
  );
}
