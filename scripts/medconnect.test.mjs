import assert from "node:assert/strict";
import { test } from "node:test";
import {
  nearestPharmacies,
  parseClinicianOnboarding,
  parseMedConnectRequest,
  parsePharmacyOnboarding,
} from "../server/lib/medconnect.js";

const clinicianId = "11111111-1111-4111-8111-111111111111";
const pharmacyId = "22222222-2222-4222-8222-222222222222";

const valid = {
  patientName: "Amina Nakato",
  phone: "+256 772 120 556",
  addressLine: "Plot 12, Bukoto Road",
  fulfilment: "delivery",
  clinicianId,
  pharmacyId,
  prescription: "Amoxicillin 500mg, one capsule three times a day, 7 days",
  consent: true,
};

test("a consented Kampala prescription request is accepted", () => {
  const parsed = parseMedConnectRequest(valid);
  assert.equal(parsed.error, undefined);
  assert.equal(parsed.value.phone, "0772120556");
  assert.equal(parsed.value.clinician_id, clinicianId);
  assert.equal(parsed.value.pharmacy_id, pharmacyId);
  assert.equal(parsed.value.fulfilment, "delivery");
  assert.equal(parsed.value.status, "received");
  assert.equal(parsed.value.patient_name, "Amina Nakato");
});

test("a request needs a certified clinician and pharmacy", () => {
  const parsed = parseMedConnectRequest({ ...valid, clinicianId: "", pharmacyId: "not-an-id" });
  assert.match(parsed.error, /clinician/);
});

test("a request without consent is refused", () => {
  const parsed = parseMedConnectRequest({ ...valid, consent: false });
  assert.match(parsed.error, /Consent/);
});

test("onboarding a clinician starts as pending", () => {
  const parsed = parseClinicianOnboarding({
    fullName: "Dr Achen",
    phone: "0772120556",
    licenceNumber: "UG-MD-20481",
  });
  assert.equal(parsed.value.status, "pending");
  assert.equal(parsed.value.licence_number, "UG-MD-20481");
});

test("a pharmacy needs coordinates before it can be onboarded", () => {
  const parsed = parsePharmacyOnboarding({
    name: "One Source Pharmacy",
    licenceNumber: "NDA-9921",
    addressLine: "Plot 4, Nakawa",
  });
  assert.match(parsed.error, /location/);
});

test("location picks the nearer certified pharmacy", () => {
  const nearest = nearestPharmacies(
    { latitude: 0.3476, longitude: 32.5825 },
    [
      { id: "far", latitude: 0.4, longitude: 32.7 },
      { id: "near", latitude: 0.348, longitude: 32.583 },
    ]
  );
  assert.equal(nearest[0].id, "near");
  assert.ok(nearest[0].distanceKm < nearest[1].distanceKm);
});

test("a short prescription is refused", () => {
  const parsed = parseMedConnectRequest({ ...valid, prescription: "tablets" });
  assert.match(parsed.error, /Prescription/);
});
