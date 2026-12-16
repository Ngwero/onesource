/**
 * The old PharmaMarket catalog files now return a grey "PM" placeholder.
 * Their storefront search still has the real photo on cdn.pharmamarket.be.
 * Match each pharmacy product by its supplier SKU and store that photo URL.
 *
 *   ALGOLIA_APP_ID=... ALGOLIA_API_KEY=... node scripts/refresh-pharmacy-images.js --dry-run
 *   ALGOLIA_APP_ID=... ALGOLIA_API_KEY=... node scripts/refresh-pharmacy-images.js
 */
import fs from "node:fs";
import { requireSupabase } from "../lib/supabase.js";

const dryRun = process.argv.includes("--dry-run");
const limitArg = Number(flagValue("--limit") || 0);
const APP = process.env.ALGOLIA_APP_ID?.trim();
const KEY = process.env.ALGOLIA_API_KEY?.trim();
const INDEX = process.env.ALGOLIA_INDEX?.trim() || "magento2_production_en_products";
const BATCH = 40;

function flagValue(flag) {
  const i = process.argv.indexOf(flag);
  return i === -1 ? null : process.argv[i + 1] ?? null;
}

function skuOf(id) {
  const match = String(id).match(/-pm-(.+)$/);
  return match ? match[1] : "";
}

function searchTitle(title) {
  return String(title ?? "")
    .replace(/\s+[–-]\s+One Source\s*$/i, "")
    .trim();
}

async function fetchPharmacy(db) {
  const pageSize = 1000;
  let from = 0;
  const rows = [];
  for (;;) {
    const { data, error } = await db
      .from("products")
      .select("id,title,image,details")
      .like("id", "pharmacy-%")
      .range(from, from + pageSize - 1);
    if (error) throw error;
    const chunk = data ?? [];
    rows.push(...chunk);
    if (chunk.length < pageSize) break;
    from += pageSize;
  }
  return rows;
}

async function searchBatch(products) {
  const response = await fetch(`https://${APP}-dsn.algolia.net/1/indexes/*/queries`, {
    method: "POST",
    headers: {
      "X-Algolia-Application-Id": APP,
      "X-Algolia-API-Key": KEY,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      requests: products.map((product) => ({
        indexName: INDEX,
        query: searchTitle(product.title),
        hitsPerPage: 5,
        attributesToRetrieve: ["sku", "image_url"],
      })),
    }),
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.message || `Algolia ${response.status}`);
  return body.results ?? [];
}

function photoFor(product, result) {
  const sku = skuOf(product.id);
  const hit = (result?.hits ?? []).find(
    (item) =>
      item.sku === sku &&
      typeof item.image_url === "string" &&
      item.image_url.includes("cdn.pharmamarket.be/")
  );
  return hit?.image_url ?? "";
}

async function main() {
  if (!APP || !KEY) {
    throw new Error("Set ALGOLIA_APP_ID and ALGOLIA_API_KEY.");
  }
  const db = requireSupabase();
  const products = (await fetchPharmacy(db)).filter(
    (product) =>
      skuOf(product.id) &&
      typeof product.image === "string" &&
      product.image.includes("pharmamarket.eu/media/catalog/product")
  );
  const todo = limitArg > 0 ? products.slice(0, limitArg) : products;
  console.log(`Pharmacy placeholders: ${products.length}. Updating ${todo.length}.`);

  const backupPath = "/tmp/pharmacy-image-backup.jsonl";
  if (!dryRun) fs.writeFileSync(backupPath, "");

  let updated = 0;
  let missed = 0;
  for (let i = 0; i < todo.length; i += BATCH) {
    const batch = todo.slice(i, i + BATCH);
    const writes = [];
    const results = await searchBatch(batch);
    for (let n = 0; n < batch.length; n += 1) {
      const product = batch[n];
      const image = photoFor(product, results[n]);
      if (!image || image === product.image) {
        missed += 1;
        continue;
      }
      if (dryRun) {
        if (updated < 8) console.log(`${product.id} → ${image}`);
        updated += 1;
        continue;
      }
      const details =
        product.details && typeof product.details === "object" ? { ...product.details } : {};
      const images = Array.isArray(details.images) ? [...details.images] : [];
      if (images.length) images[0] = image;
      else images.push(image);
      details.images = images;
      const quality =
        details.pharmacyImageQuality && typeof details.pharmacyImageQuality === "object"
          ? { ...details.pharmacyImageQuality }
          : {};
      details.pharmacyImageQuality = { ...quality, status: "verified", image };
      writes.push({ id: product.id, previous: product.image, image, details });
    }
    if (!dryRun && writes.length) {
      await Promise.all(
        writes.map(async (row) => {
          fs.appendFileSync(backupPath, `${JSON.stringify({ id: row.id, image: row.previous })}\n`);
          const { error } = await db
            .from("products")
            .update({ image: row.image, details: row.details })
            .eq("id", row.id);
          if (error) throw error;
        })
      );
      updated += writes.length;
    }
    process.stdout.write(`\r${Math.min(i + BATCH, todo.length)}/${todo.length}`);
  }
  process.stdout.write("\n");
  console.log(`${dryRun ? "Would update" : "Updated"} ${updated}. No matching photo: ${missed}.`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
