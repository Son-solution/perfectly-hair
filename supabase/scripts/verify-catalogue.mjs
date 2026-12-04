#!/usr/bin/env node
/**
 * Compares the live catalogue tables with src/content/data/catalogue.ts (the source of truth).
 * No values are copied: the TS file is imported directly (Node ≥ 23 strips types).
 *
 * 1. Export the tables (read-only):
 *      supabase db query --remote=<url> --read-only -o json -f supabase/scripts/verify-catalogue.sql > db.json
 * 2. node supabase/scripts/verify-catalogue.mjs db.json
 * Exit code 0 = identical, 1 = differences (listed).
 */
import { readFileSync } from "node:fs";
import { categories, services } from "../../src/content/data/catalogue.ts";

const file = process.argv[2];
if (!file) {
  console.error("usage: verify-catalogue.mjs <db-export.json>");
  process.exit(2);
}
const raw = JSON.parse(readFileSync(file, "utf8"));
const rows = raw.rows ?? raw;
const db = rows[0]?.catalogue ?? rows[0];
const diffs = [];
// Key-order-independent serialisation (jsonb reorders object keys).
const canon = (v) => Array.isArray(v) ? `[${v.map(canon).join(",")}]`
  : v && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(",")}}`
  : JSON.stringify(v ?? null);
const eq = (path, a, b) => {
  if (canon(a) !== canon(b)) diffs.push(`${path}: catalogue.ts=${canon(a)} db=${canon(b)}`);
};

// categories
eq("categories.count", categories.length, db.categories.length);
for (const c of categories) {
  const d = db.categories.find((x) => x.id === c.id);
  if (!d) { diffs.push(`category ${c.id} missing`); continue; }
  eq(`category ${c.id}.audience`, c.slug, d.audience);
  for (const [k, col] of [["label", "label"], ["numeral", "numeral"], ["order", "sort_order"], ["visible", "is_visible"],
    ["eyebrow", "eyebrow"], ["title", "title"], ["titleItalic", "title_italic"], ["intro", "intro"], ["teaser", "teaser"],
    ["heroImageId", "hero_image_id"], ["detailImageId", "detail_image_id"], ["principles", "principles"]]) {
    eq(`category ${c.id}.${k}`, c[k], d[col]);
  }
}

// services + prices
eq("services.count", services.length, db.services.length);
let priceRows = 0;
for (const s of services) {
  const d = db.services.find((x) => x.id === s.id);
  if (!d) { diffs.push(`service ${s.id} missing`); continue; }
  eq(`service ${s.id}.name`, s.name, d.name);
  eq(`service ${s.id}.description`, s.description, d.description);
  eq(`service ${s.id}.order`, s.order, d.sort_order);
  eq(`service ${s.id}.visible`, s.visible, d.is_visible);
  eq(`service ${s.id}.source`, s.source, d.source);
  eq(`service ${s.id}.status`, "active", d.status);
  for (const a of ["herren", "damen", "kinder"]) {
    const p = s.prices[a];
    const r = db.prices.find((x) => x.service_id === s.id && x.audience === a && x.location_id === null);
    if (!p.available) {
      if (r) diffs.push(`price ${s.id}/${a}: not offered in catalogue.ts but present in db`);
      continue;
    }
    priceRows++;
    if (!r) { diffs.push(`price ${s.id}/${a}: missing in db`); continue; }
    eq(`price ${s.id}/${a}.priceCents`, p.priceCents, r.price_cents);
    eq(`price ${s.id}/${a}.priceIsFrom`, p.priceIsFrom, r.price_is_from);
    eq(`price ${s.id}/${a}.durationMin`, p.durationMin, r.duration_min);
    eq(`price ${s.id}/${a}.lengths`, p.lengths,
      r.price_kurz_cents === null && r.price_mittel_cents === null && r.price_lang_cents === null
        ? null : { kurz: r.price_kurz_cents, mittel: r.price_mittel_cents, lang: r.price_lang_cents });
    eq(`price ${s.id}/${a}.currency`, "EUR", r.currency);
  }
}
eq("prices.count (offered audiences)", priceRows, db.prices.filter((x) => x.location_id === null).length);

if (diffs.length) {
  console.log(`DIFFERENCES (${diffs.length}):\n` + diffs.join("\n"));
  process.exit(1);
}
console.log(`catalogue identical: ${categories.length} categories, ${services.length} services, ${priceRows} audience prices`);
