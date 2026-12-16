/** Patient prescription requests for One Source MedConnect. Kampala service zone. */

export const MEDCONNECT_AREAS = [
  "Kampala Central",
  "Nakawa",
  "Makindye",
  "Kawempe",
  "Rubaga",
  "Wakiso",
  "Mukono",
];

const FULFILMENT = new Set(["delivery", "pickup"]);
const CERT_STATUS = new Set(["pending", "certified", "revoked"]);
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function ugandaPhone(value) {
  const digits = String(value ?? "").replace(/\D/g, "");
  let local = digits.startsWith("256") ? digits.slice(3) : digits;
  if (local.startsWith("0")) local = local.slice(1);
  if (local.length !== 9) return { error: "Enter a Uganda mobile number." };
  return { value: `0${local}` };
}

function uuid(value, label) {
  const id = String(value ?? "").trim();
  if (!UUID_RE.test(id)) return { error: `${label} is required.` };
  return { value: id };
}

function text(value, { min, max, label }) {
  const cleaned = String(value ?? "").replace(/\s+/g, " ").trim();
  if (cleaned.length < min || cleaned.length > max) {
    return { error: `${label} must be ${min}–${max} characters.` };
  }
  return { value: cleaned };
}

export function parseMedConnectRequest(body = {}) {
  const name = text(body.patientName ?? body.patient_name, {
    min: 2,
    max: 80,
    label: "Patient name",
  });
  if (name.error) return { error: name.error };

  const phone = ugandaPhone(body.phone);
  if (phone.error) return { error: phone.error };

  const clinician = uuid(body.clinicianId ?? body.clinician_id, "A certified clinician");
  if (clinician.error) return { error: clinician.error };
  const pharmacy = uuid(body.pharmacyId ?? body.pharmacy_id, "A certified pharmacy");
  if (pharmacy.error) return { error: pharmacy.error };

  const address = text(body.addressLine ?? body.address_line, {
    min: 5,
    max: 160,
    label: "Address",
  });
  if (address.error) return { error: address.error };

  const fulfilment = String(body.fulfilment ?? "").trim();
  if (!FULFILMENT.has(fulfilment)) {
    return { error: "Choose home delivery or pharmacy pickup." };
  }

  const prescription = text(body.prescription, {
    min: 10,
    max: 1000,
    label: "Prescription",
  });
  if (prescription.error) return { error: prescription.error };

  if (body.consent !== true) {
    return { error: "Consent is required before a pharmacy can see this prescription." };
  }

  return {
    value: {
      patient_name: name.value,
      phone: phone.value,
      address_line: address.value,
      fulfilment,
      prescription: prescription.value,
      clinician_id: clinician.value,
      pharmacy_id: pharmacy.value,
      consent_at: new Date().toISOString(),
      status: "received",
    },
  };
}

export function parseClinicianOnboarding(body = {}) {
  const name = text(body.fullName ?? body.full_name, { min: 2, max: 80, label: "Clinician name" });
  if (name.error) return { error: name.error };
  const phone = ugandaPhone(body.phone);
  if (phone.error) return { error: phone.error };
  const licence = text(body.licenceNumber ?? body.licence_number, {
    min: 4,
    max: 40,
    label: "Licence number",
  });
  if (licence.error) return { error: licence.error };
  return {
    value: { full_name: name.value, phone: phone.value, licence_number: licence.value, status: "pending" },
  };
}

export function parsePharmacyOnboarding(body = {}) {
  const name = text(body.name, { min: 2, max: 80, label: "Pharmacy name" });
  if (name.error) return { error: name.error };
  const licence = text(body.licenceNumber ?? body.licence_number, {
    min: 4,
    max: 40,
    label: "Licence number",
  });
  if (licence.error) return { error: licence.error };
  const address = text(body.addressLine ?? body.address_line, {
    min: 5,
    max: 160,
    label: "Address",
  });
  if (address.error) return { error: address.error };
  const latitude = Number(body.latitude);
  const longitude = Number(body.longitude);
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
    return { error: "Set the pharmacy location." };
  }
  if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    return { error: "Set the pharmacy location." };
  }
  return {
    value: {
      name: name.value,
      licence_number: licence.value,
      address_line: address.value,
      latitude,
      longitude,
      status: "pending",
    },
  };
}

export function parseCertificationStatus(value) {
  const status = String(value ?? "").trim().toLowerCase();
  if (!CERT_STATUS.has(status)) return { error: "Choose pending, certified, or revoked." };
  return { value: status };
}

/** Kilometres between two WGS84 points. */
export function distanceKm(fromLat, fromLng, toLat, toLng) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(toLat - fromLat);
  const dLng = toRad(toLng - fromLng);
  const lat1 = toRad(fromLat);
  const lat2 = toRad(toLat);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function nearestPharmacies(origin, pharmacies, limit = 3) {
  return pharmacies
    .map((pharmacy) => ({
      ...pharmacy,
      distanceKm: distanceKm(origin.latitude, origin.longitude, pharmacy.latitude, pharmacy.longitude),
    }))
    .sort((a, b) => a.distanceKm - b.distanceKm)
    .slice(0, limit);
}

export function isMissingMedConnectTable(error) {
  const code = String(error?.code ?? "");
  const message = String(error?.message ?? error ?? "").toLowerCase();
  return (
    code === "42P01" ||
    code === "PGRST205" ||
    (message.includes("medconnect_") &&
      (message.includes("does not exist") ||
        message.includes("schema cache") ||
        message.includes("could not find")))
  );
}
