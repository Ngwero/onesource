import { Router } from "express";
import { requireSupabase } from "../lib/supabase.js";
import {
  isMissingMedConnectTable,
  nearestPharmacies,
  parseCertificationStatus,
  parseClinicianOnboarding,
  parseMedConnectRequest,
  parsePharmacyOnboarding,
} from "../lib/medconnect.js";

const SETUP_HINT =
  "MedConnect is not installed yet. Run server/supabase/medconnect.sql in the Supabase SQL editor.";

function maskLicence(value) {
  const licence = String(value ?? "");
  if (licence.length <= 4) return licence;
  return `${"•".repeat(Math.max(0, licence.length - 4))}${licence.slice(-4)}`;
}

function publicClinician(row) {
  return { id: row.id, name: row.full_name, licence: maskLicence(row.licence_number) };
}

function publicPharmacy(row) {
  return {
    id: row.id,
    name: row.name,
    address: row.address_line,
    licence: maskLicence(row.licence_number),
    latitude: row.latitude,
    longitude: row.longitude,
    distanceKm: row.distanceKm,
  };
}

function setupOrThrow(error, res) {
  if (isMissingMedConnectTable(error)) {
    res.status(503).json({ error: SETUP_HINT });
    return true;
  }
  return false;
}

export function createMedConnectRouter() {
  const router = Router();

  router.get("/clinicians", async (_req, res) => {
    try {
      const db = requireSupabase();
      const { data, error } = await db
        .from("medconnect_clinicians")
        .select("id, full_name, licence_number")
        .eq("status", "certified")
        .order("full_name");
      if (error) {
        if (setupOrThrow(error, res)) return;
        throw error;
      }
      res.json({ clinicians: (data ?? []).map(publicClinician) });
    } catch (error) {
      console.error("[medconnect] clinicians failed:", error.message);
      res.status(500).json({ error: "Could not load certified clinicians." });
    }
  });

  router.get("/pharmacies/nearby", async (req, res) => {
    const latitude = Number(req.query.lat);
    const longitude = Number(req.query.lng);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
      return res.status(400).json({ error: "Location is required." });
    }
    try {
      const db = requireSupabase();
      const { data, error } = await db
        .from("medconnect_pharmacies")
        .select("id, name, address_line, licence_number, latitude, longitude")
        .eq("status", "certified");
      if (error) {
        if (setupOrThrow(error, res)) return;
        throw error;
      }
      const nearest = nearestPharmacies({ latitude, longitude }, data ?? [], 3).map(publicPharmacy);
      res.json({ pharmacies: nearest });
    } catch (error) {
      console.error("[medconnect] nearby pharmacies failed:", error.message);
      res.status(500).json({ error: "Could not find a nearby pharmacy." });
    }
  });

  router.get("/onboarding/clinicians", async (_req, res) => {
    try {
      const db = requireSupabase();
      const { data, error } = await db
        .from("medconnect_clinicians")
        .select("id, full_name, phone, licence_number, status, created_at")
        .order("created_at", { ascending: false });
      if (error) {
        if (setupOrThrow(error, res)) return;
        throw error;
      }
      res.json({ clinicians: data ?? [] });
    } catch (error) {
      console.error("[medconnect] clinician list failed:", error.message);
      res.status(500).json({ error: "Could not load clinicians." });
    }
  });

  router.post("/onboarding/clinicians", async (req, res) => {
    const parsed = parseClinicianOnboarding(req.body);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    try {
      const db = requireSupabase();
      const { data, error } = await db
        .from("medconnect_clinicians")
        .insert(parsed.value)
        .select("id, full_name, phone, licence_number, status")
        .single();
      if (error) {
        if (setupOrThrow(error, res)) return;
        throw error;
      }
      res.status(201).json({ clinician: data });
    } catch (error) {
      console.error("[medconnect] clinician onboarding failed:", error.message);
      res.status(500).json({ error: "Could not add the clinician." });
    }
  });

  router.patch("/onboarding/clinicians/:id", async (req, res) => {
    const status = parseCertificationStatus(req.body.status);
    if (status.error) return res.status(400).json({ error: status.error });
    try {
      const db = requireSupabase();
      const { data, error } = await db
        .from("medconnect_clinicians")
        .update({ status: status.value })
        .eq("id", req.params.id)
        .select("id, full_name, status")
        .maybeSingle();
      if (error) {
        if (setupOrThrow(error, res)) return;
        throw error;
      }
      if (!data) return res.status(404).json({ error: "Clinician not found." });
      res.json({ clinician: data });
    } catch (error) {
      console.error("[medconnect] clinician certification failed:", error.message);
      res.status(500).json({ error: "Could not update the clinician." });
    }
  });

  router.get("/onboarding/pharmacies", async (_req, res) => {
    try {
      const db = requireSupabase();
      const { data, error } = await db
        .from("medconnect_pharmacies")
        .select("id, name, licence_number, address_line, latitude, longitude, status, created_at")
        .order("created_at", { ascending: false });
      if (error) {
        if (setupOrThrow(error, res)) return;
        throw error;
      }
      res.json({ pharmacies: data ?? [] });
    } catch (error) {
      console.error("[medconnect] pharmacy list failed:", error.message);
      res.status(500).json({ error: "Could not load pharmacies." });
    }
  });

  router.post("/onboarding/pharmacies", async (req, res) => {
    const parsed = parsePharmacyOnboarding(req.body);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    try {
      const db = requireSupabase();
      const { data, error } = await db
        .from("medconnect_pharmacies")
        .insert(parsed.value)
        .select("id, name, licence_number, address_line, latitude, longitude, status")
        .single();
      if (error) {
        if (setupOrThrow(error, res)) return;
        throw error;
      }
      res.status(201).json({ pharmacy: data });
    } catch (error) {
      console.error("[medconnect] pharmacy onboarding failed:", error.message);
      res.status(500).json({ error: "Could not add the pharmacy." });
    }
  });

  router.patch("/onboarding/pharmacies/:id", async (req, res) => {
    const status = parseCertificationStatus(req.body.status);
    if (status.error) return res.status(400).json({ error: status.error });
    try {
      const db = requireSupabase();
      const { data, error } = await db
        .from("medconnect_pharmacies")
        .update({ status: status.value })
        .eq("id", req.params.id)
        .select("id, name, status")
        .maybeSingle();
      if (error) {
        if (setupOrThrow(error, res)) return;
        throw error;
      }
      if (!data) return res.status(404).json({ error: "Pharmacy not found." });
      res.json({ pharmacy: data });
    } catch (error) {
      console.error("[medconnect] pharmacy certification failed:", error.message);
      res.status(500).json({ error: "Could not update the pharmacy." });
    }
  });

  router.post("/requests", async (req, res) => {
    const parsed = parseMedConnectRequest(req.body);
    if (parsed.error) return res.status(400).json({ error: parsed.error });

    try {
      const db = requireSupabase();
      const [clinicianResult, pharmacyResult] = await Promise.all([
        db
          .from("medconnect_clinicians")
          .select("id, full_name, status")
          .eq("id", parsed.value.clinician_id)
          .maybeSingle(),
        db
          .from("medconnect_pharmacies")
          .select("id, name, address_line, status")
          .eq("id", parsed.value.pharmacy_id)
          .maybeSingle(),
      ]);
      if (clinicianResult.error) {
        if (setupOrThrow(clinicianResult.error, res)) return;
        throw clinicianResult.error;
      }
      if (pharmacyResult.error) {
        if (setupOrThrow(pharmacyResult.error, res)) return;
        throw pharmacyResult.error;
      }
      if (!clinicianResult.data || clinicianResult.data.status !== "certified") {
        return res.status(400).json({ error: "The clinician must be certified." });
      }
      if (!pharmacyResult.data || pharmacyResult.data.status !== "certified") {
        return res.status(400).json({ error: "The pharmacy must be certified." });
      }

      const { data, error } = await db
        .from("medconnect_requests")
        .insert({
          ...parsed.value,
          prescriber_name: clinicianResult.data.full_name,
          area: pharmacyResult.data.address_line,
        })
        .select("id, status")
        .single();
      if (error) {
        if (setupOrThrow(error, res)) return;
        throw error;
      }
      res.status(201).json({
        id: data.id,
        reference: String(data.id).slice(0, 8).toUpperCase(),
        status: data.status,
      });
    } catch (error) {
      console.error("[medconnect] request failed:", error.message);
      res.status(500).json({ error: "Could not send your prescription request." });
    }
  });

  return router;
}

export default createMedConnectRouter();
