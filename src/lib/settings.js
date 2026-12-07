import { query } from '../db.js';

// Анхны утгууд. Super admin-аас өөрчилнө (DB-д утга байвал тэр нь давуу).
export const DEFAULT_SETTINGS = {
  listing_price: 5000, // амьтны зар (үнэ нь босгоос дээш)
  listing_price_low: 3000, // амьтны зар (үнэ нь босго хүртэл)
  low_price_threshold: 100000, // энэ үнэ хүртэлх амьтанд хямд үнэ
  product_price: 2000, // бараа (хувь хүн)
  service_price: 15000, // үйлчилгээ (багцгүй үед нэг зар)
  listing_days: 30,
  adopt_price: 0,
  adopt_max_active: 3, // нэг хэрэглэгчийн зэрэг идэвхтэй үрчлүүлэх зар
  first_listing_free: true, // хэрэглэгч бүрийн анхны төлбөртэй зарын суурь үнэ үнэгүй
  frame_prices: { gold: 3000, stars: 3000, rainbow: 3000, hearts: 3000, vip: 5000 },
  bank_info: { bank: 'Голомт банк', account: '3005157476', holder: '', note: 'Гүйлгээний утга дээр лавлах кодоо заавал бичнэ үү.' }
};

const FRAME_NAMES = {
  gold: 'Алтан гялбаа',
  stars: 'Одот гялбаа',
  rainbow: 'Солонго',
  hearts: 'Зүрхэн бороо',
  vip: 'VIP титэм'
};

let cache = null;
let cacheAt = 0;
const TTL = 30_000;

export async function getSettings() {
  if (cache && Date.now() - cacheAt < TTL) return cache;
  const { rows } = await query('SELECT key, value FROM settings');
  const merged = { ...DEFAULT_SETTINGS };
  for (const row of rows) merged[row.key] = row.value;
  cache = merged;
  cacheAt = Date.now();
  return merged;
}

export async function updateSettings(patch) {
  for (const [key, value] of Object.entries(patch)) {
    if (!(key in DEFAULT_SETTINGS)) continue;
    await query(
      `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2::jsonb, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [key, JSON.stringify(value)]
    );
  }
  cache = null;
  return getSettings();
}

/** Зарын суурь үнэ (frame-гүй, хөнгөлөлтгүй) */
export function basePrice({ type, category, price }, settings) {
  if (type === 'product') return Number(settings.product_price ?? 2000);
  if (type === 'service') return Number(settings.service_price ?? 15000);
  if (category === 'adopt') return Number(settings.adopt_price ?? 0);
  const threshold = Number(settings.low_price_threshold ?? 100000);
  const p = price === null || price === undefined || price === '' ? null : Number(price);
  if (p !== null && !Number.isNaN(p) && p <= threshold) return Number(settings.listing_price_low ?? 3000);
  return Number(settings.listing_price ?? 5000);
}

/**
 * Зарын төлбөр: суурь үнэ + төлбөртэй frame.
 * - packageLabel: багцаар хамрагдсан → суурь үнэ 0 (frame-ийн төлбөр хэвээр)
 * - firstFree: анхны үнэгүй зар → суурь үнэ 0
 * - quotaFullLabel: багц дүүрсэн тул энгийн үнээр тооцож буйг тайлбарлана
 */
export function priceFor(listing, settings, { firstFree = false, packageLabel = null, quotaFullLabel = null } = {}) {
  const fullBase = basePrice(listing, settings);
  const covered = Boolean(packageLabel) && fullBase > 0;
  const appliedFree = !covered && firstFree && fullBase > 0;
  const base = covered || appliedFree ? 0 : fullBase;
  const frameFee = listing.type === 'pet' ? Number(settings.frame_prices?.[listing.frame] || 0) : 0;
  const days = settings.listing_days;
  const label = listing.type === 'service' ? `Үйлчилгээний хуудас (${days} хоног)` : `Зар байршуулах (${days} хоног)`;

  const breakdown = [];
  if (covered) breakdown.push({ label: `Багц: ${packageLabel}`, amount: 0 });
  else if (appliedFree) breakdown.push({ label: `${label} — анхны зар үнэгүй`, amount: 0 });
  else if (base > 0) breakdown.push({ label: quotaFullLabel ? `${label} — ${quotaFullLabel}` : label, amount: base });
  if (frameFee > 0) breakdown.push({ label: `Төлбөртэй frame: ${FRAME_NAMES[listing.frame] || listing.frame}`, amount: frameFee });

  return { amount: base + frameFee, breakdown, firstFree: appliedFree, covered };
}

/**
 * Хэрэглэгч анхны үнэгүй зараа ашиглах эрхтэй эсэх.
 * Үрчлүүлэхээс бусад зар (устгасан ч гэсэн) нэг ч удаа оруулж байгаагүй бол эрхтэй.
 */
export async function isFirstFreeEligible(client, userId, settings) {
  if (settings.first_listing_free === false) return false;
  const { rows } = await client.query(
    `SELECT 1 FROM listings WHERE user_id = $1 AND NOT (type = 'pet' AND category = 'adopt') LIMIT 1`,
    [userId]
  );
  return rows.length === 0;
}

/** Шалгалт хүлээж буй болон идэвхтэй үрчлүүлэх зарын тоо */
export async function countOpenAdopts(client, userId) {
  const { rows } = await client.query(
    `SELECT count(*)::int AS n FROM listings
     WHERE user_id = $1 AND type = 'pet' AND category = 'adopt' AND deleted_at IS NULL
       AND status IN ('pending_review', 'active')`,
    [userId]
  );
  return rows[0].n;
}