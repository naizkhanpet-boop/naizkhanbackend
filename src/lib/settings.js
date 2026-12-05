import { query } from '../db.js';

// Анхны утгууд. Super admin-аас өөрчилнө.
// ⚠️ frame_prices — жишээ үнэ. Өөрийн үнээ super admin > Тохиргоо хэсэгт оруул.
export const DEFAULT_SETTINGS = {
  listing_price: 5000, // амьтны зар
  product_price: 3000, // бараа
  service_price: 15000, // үйлчилгээ (сарын байршуулалт)
  listing_days: 30,
  adopt_price: 0,
  frame_prices: { gold: 3000, stars: 3000, rainbow: 3000, hearts: 3000, vip: 5000 },
  bank_info: { bank: 'Голомт банк', account: '3005157476', holder: '', note: 'Гүйлгээний утга дээр лавлах кодоо заавал бичнэ үү.' }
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

/** Зарын үнэ тооцоолох: суурь үнэ + төлбөртэй frame */
export function priceFor({ type, category, frame }, settings) {
  let base;
  if (type === 'product') base = Number(settings.product_price ?? 3000);
  else if (type === 'service') base = Number(settings.service_price ?? 15000);
  else if (category === 'adopt') base = Number(settings.adopt_price);
  else base = Number(settings.listing_price);
  // Frame зөвхөн амьтны зарт
  const frameFee = type === 'pet' ? Number(settings.frame_prices?.[frame] || 0) : 0;
  const breakdown = [];
  if (base > 0) breakdown.push({ label: `Зар байршуулах (${settings.listing_days} хоног)`, amount: base });
  if (frameFee > 0) breakdown.push({ label: `Төлбөртэй frame: ${frame}`, amount: frameFee });
  return { amount: base + frameFee, breakdown };
}
