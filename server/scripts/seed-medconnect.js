/**
 * Dummy certified clinicians and Kampala pharmacies for MedConnect.
 * Safe to run again: rows use fixed ids and are upserted.
 *
 *   node scripts/seed-medconnect.js
 */
import { requireSupabase } from "../lib/supabase.js";

const clinicians = [
  { id: "a1111111-1111-4111-8111-111111111111", full_name: "Dr Sarah Namubiru", phone: "0772100101", licence_number: "UMD-10421", status: "certified" },
  { id: "a2222222-2222-4222-8222-222222222222", full_name: "Dr James Okello", phone: "0772100102", licence_number: "UMD-11804", status: "certified" },
  { id: "a3333333-3333-4333-8333-333333333333", full_name: "Dr Amina Nakato", phone: "0772100103", licence_number: "UMD-12290", status: "certified" },
  { id: "a4444444-4444-4444-8444-444444444444", full_name: "Dr Peter Ssemakula", phone: "0752100104", licence_number: "UMD-13017", status: "certified" },
  { id: "a5555555-5555-4555-8555-555555555555", full_name: "Dr Grace Atim", phone: "0702100105", licence_number: "UMD-14155", status: "certified" },
  { id: "a6666666-6666-4666-8666-666666666666", full_name: "Dr David Mugisha", phone: "0782100106", licence_number: "UMD-15088", status: "certified" },
];

const pharmacies = [
  { id: "b1111111-1111-4111-8111-111111111111", name: "One Source Pharmacy, Nakawa", licence_number: "NDA-2201", address_line: "Ntinda Road, Nakawa, Kampala", latitude: 0.333, longitude: 32.6135, status: "certified" },
  { id: "b2222222-2222-4222-8222-222222222222", name: "Vine Pharmacy, Kololo", licence_number: "NDA-1844", address_line: "Acacia Mall, Kololo, Kampala", latitude: 0.3366, longitude: 32.5862, status: "certified" },
  { id: "b3333333-3333-4333-8333-333333333333", name: "Pharmacy Plus, Garden City", licence_number: "NDA-0912", address_line: "Garden City, Yusuf Lule Road, Kampala", latitude: 0.3186, longitude: 32.5869, status: "certified" },
  { id: "b4444444-4444-4444-8444-444444444444", name: "Ecopharm, Ntinda", licence_number: "NDA-3077", address_line: "Ntinda Shopping Centre, Kampala", latitude: 0.3548, longitude: 32.6128, status: "certified" },
  { id: "b5555555-5555-4555-8555-555555555555", name: "Friecca Pharmacy, Wandegeya", licence_number: "NDA-2560", address_line: "Bombo Road, Wandegeya, Kampala", latitude: 0.3338, longitude: 32.5702, status: "certified" },
  { id: "b6666666-6666-4666-8666-666666666666", name: "Abacus Pharma, Bugolobi", licence_number: "NDA-4118", address_line: "Luthuli Avenue, Bugolobi, Kampala", latitude: 0.3148, longitude: 32.6102, status: "certified" },
  { id: "b7777777-7777-4777-8777-777777777777", name: "Mengo Pharmacy, Rubaga", licence_number: "NDA-1683", address_line: "Rubaga Road, Mengo, Kampala", latitude: 0.3045, longitude: 32.556, status: "certified" },
  { id: "b8888888-8888-4888-8888-888888888888", name: "Kawempe Community Pharmacy", licence_number: "NDA-5290", address_line: "Bwaise-Kawempe Road, Kawempe, Kampala", latitude: 0.379, longitude: 32.557, status: "certified" },
];

const db = requireSupabase();
const { error: clinicianError } = await db.from("medconnect_clinicians").upsert(clinicians, { onConflict: "id" });
if (clinicianError) throw clinicianError;
const { error: pharmacyError } = await db.from("medconnect_pharmacies").upsert(pharmacies, { onConflict: "id" });
if (pharmacyError) throw pharmacyError;
console.log(`Seeded ${clinicians.length} clinicians and ${pharmacies.length} pharmacies.`);
