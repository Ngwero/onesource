import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { PageContainer } from "../components/PageContainer";
import {
  fetchCertifiedClinicians,
  fetchNearbyPharmacies,
  submitMedConnectRequest,
  type MedConnectClinician,
  type MedConnectPharmacy,
} from "../api/client";

const STEPS = ["stepPrescribe", "stepPharmacy", "stepOrder", "stepDeliver"] as const;

const fieldClass = "medconnect-field";

function formatDistance(km: number) {
  if (km < 1) return `${Math.max(1, Math.round(km * 1000))} m`;
  return `${km.toFixed(1)} km`;
}

export function MedConnectPage() {
  const { t } = useTranslation();
  const [step, setStep] = useState(0);
  const [clinicians, setClinicians] = useState<MedConnectClinician[]>([]);
  const [cliniciansReady, setCliniciansReady] = useState(false);
  const [clinicianId, setClinicianId] = useState("");
  const [pharmacy, setPharmacy] = useState<MedConnectPharmacy | null>(null);
  const [locating, setLocating] = useState(false);
  const [patientName, setPatientName] = useState("");
  const [phone, setPhone] = useState("");
  const [addressLine, setAddressLine] = useState("");
  const [prescription, setPrescription] = useState("");
  const [consent, setConsent] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reference, setReference] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchCertifiedClinicians()
      .then((rows) => {
        if (!cancelled) setClinicians(rows);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : t("pharmacy.medconnect.failed"));
      })
      .finally(() => {
        if (!cancelled) setCliniciansReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [t]);

  const findPharmacy = () => {
    setError(null);
    if (!navigator.geolocation) {
      setError(t("pharmacy.medconnect.locateDenied"));
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      async (position) => {
        try {
          const rows = await fetchNearbyPharmacies(position.coords.latitude, position.coords.longitude);
          setPharmacy(rows[0] ?? null);
          if (!rows[0]) setError(t("pharmacy.medconnect.pharmacyNone"));
        } catch (err) {
          setPharmacy(null);
          setError(err instanceof Error && err.message ? err.message : t("pharmacy.medconnect.failed"));
        } finally {
          setLocating(false);
        }
      },
      () => {
        setLocating(false);
        setError(t("pharmacy.medconnect.locateDenied"));
      },
      { enableHighAccuracy: true, timeout: 12000 }
    );
  };

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    if (step === 0) {
      setStep(1);
      return;
    }
    if (step === 1) {
      if (!pharmacy) {
        setError(t("pharmacy.medconnect.pharmacyNone"));
        return;
      }
      setStep(2);
      return;
    }
    if (!pharmacy) return;
    setSubmitting(true);
    try {
      const result = await submitMedConnectRequest({
        patientName,
        phone,
        addressLine,
        fulfilment: "delivery",
        clinicianId,
        pharmacyId: pharmacy.id,
        prescription,
        consent,
      });
      setReference(result.reference);
      setStep(3);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : t("pharmacy.medconnect.failed"));
    } finally {
      setSubmitting(false);
    }
  };

  const current = reference ? 3 : step;

  return (
    <PageContainer>
      <div className="medconnect">
        <Link to="/pharmacy" className="medconnect-kicker">
          {t("pharmacy.brand")}
        </Link>
        <h1 className="medconnect-title">{t("pharmacy.medconnect.title")}</h1>
        <p className="medconnect-lead">{t("pharmacy.medconnect.intro")}</p>
        <ol className="medconnect-flow" aria-label={t("pharmacy.medconnect.stepsLabel")}>
          {STEPS.map((item, index) => (
            <li
              key={item}
              aria-current={index === current ? "step" : undefined}
              data-done={index < current ? "true" : undefined}
            >
              <span className="medconnect-step-index" aria-hidden="true">
                {index + 1}
              </span>
              <span>{t(`pharmacy.medconnect.${item}`)}</span>
            </li>
          ))}
        </ol>

        {current === 3 && reference ? (
          <section className="medconnect-sheet">
            <p className="medconnect-kicker">{t("pharmacy.medconnect.sentTitle")}</p>
            <p className="medconnect-ref">{reference}</p>
            <p className="medconnect-lead">{t("pharmacy.medconnect.sentBody")}</p>
            <button
              type="button"
              className="medconnect-again"
              onClick={() => {
                setReference(null);
                setStep(0);
                setConsent(false);
                setPrescription("");
                setPharmacy(null);
              }}
            >
              {t("pharmacy.medconnect.another")}
            </button>
          </section>
        ) : (
          <form onSubmit={onSubmit} className="medconnect-sheet">
            {step === 0 && (
              <>
                <p className="medconnect-step-lead">{t("pharmacy.medconnect.prescribeLead")}</p>
                {cliniciansReady && clinicians.length === 0 && !error ? (
                  <p className="medconnect-note">{t("pharmacy.medconnect.clinicianEmpty")}</p>
                ) : (
                  <label className={fieldClass} htmlFor="mc-clinician">
                    <span>{t("pharmacy.medconnect.clinician")}</span>
                    <select
                      id="mc-clinician"
                      required
                      value={clinicianId}
                      onChange={(event) => setClinicianId(event.target.value)}
                    >
                      <option value="">{t("pharmacy.medconnect.clinicianPlaceholder")}</option>
                      {clinicians.map((clinician) => (
                        <option key={clinician.id} value={clinician.id}>
                          {clinician.name} · {t("pharmacy.medconnect.clinicianCertified")} {clinician.licence}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label className={fieldClass} htmlFor="mc-prescription">
                  <span>{t("pharmacy.medconnect.prescription")}</span>
                  <textarea
                    id="mc-prescription"
                    required
                    minLength={10}
                    value={prescription}
                    onChange={(event) => setPrescription(event.target.value)}
                    placeholder={t("pharmacy.medconnect.prescriptionHint")}
                  />
                </label>
              </>
            )}

            {step === 1 && (
              <>
                <p className="medconnect-step-lead">{t("pharmacy.medconnect.pharmacyLead")}</p>
                <button type="button" className="medconnect-locate" onClick={findPharmacy} disabled={locating}>
                  {locating ? t("pharmacy.medconnect.locating") : t("pharmacy.medconnect.locate")}
                </button>
                {pharmacy && (
                  <div className="medconnect-pharmacy">
                    <p className="medconnect-kicker">{t("pharmacy.medconnect.clinicianCertified")}</p>
                    <p className="medconnect-pharmacy-name">{pharmacy.name}</p>
                    <p>
                      {t("pharmacy.medconnect.pharmacyAway", { distance: formatDistance(pharmacy.distanceKm) })}
                    </p>
                    <p>{pharmacy.address}</p>
                  </div>
                )}
              </>
            )}

            {step === 2 && (
              <>
                <p className="medconnect-step-lead">{t("pharmacy.medconnect.orderLead")}</p>
                <div className="medconnect-grid medconnect-grid--2">
                  <label className={fieldClass} htmlFor="mc-name">
                    <span>{t("pharmacy.medconnect.patientName")}</span>
                    <input
                      id="mc-name"
                      required
                      value={patientName}
                      onChange={(event) => setPatientName(event.target.value)}
                    />
                  </label>
                  <label className={fieldClass} htmlFor="mc-phone">
                    <span>{t("pharmacy.medconnect.phone")}</span>
                    <input
                      id="mc-phone"
                      required
                      type="tel"
                      inputMode="tel"
                      placeholder="07…"
                      value={phone}
                      onChange={(event) => setPhone(event.target.value)}
                    />
                  </label>
                </div>
                <label className={fieldClass} htmlFor="mc-address">
                  <span>{t("pharmacy.medconnect.address")}</span>
                  <input
                    id="mc-address"
                    required
                    minLength={5}
                    value={addressLine}
                    onChange={(event) => setAddressLine(event.target.value)}
                  />
                </label>
                <label className="medconnect-consent" htmlFor="mc-consent">
                  <input
                    id="mc-consent"
                    type="checkbox"
                    required
                    checked={consent}
                    onChange={(event) => setConsent(event.target.checked)}
                  />
                  <span>{t("pharmacy.medconnect.consent")}</span>
                </label>
              </>
            )}

            {error && <p className="medconnect-error">{error}</p>}

            <div className="medconnect-actions">
              {step > 0 && (
                <button
                  type="button"
                  className="medconnect-back"
                  onClick={() => {
                    setError(null);
                    setStep((value) => value - 1);
                  }}
                >
                  {t("pharmacy.medconnect.back")}
                </button>
              )}
              <button
                type="submit"
                disabled={submitting || (step === 0 && cliniciansReady && clinicians.length === 0) || (step === 1 && !pharmacy)}
                className="medconnect-submit"
              >
                {step < 2
                  ? t("pharmacy.medconnect.continue")
                  : submitting
                    ? t("pharmacy.medconnect.sending")
                    : t("pharmacy.medconnect.submit")}
              </button>
            </div>
          </form>
        )}
      </div>
    </PageContainer>
  );
}
