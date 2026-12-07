// Дэлгүүр, үйлчилгээ, үржүүлэгчийн сарын багц. Үнэ өөрчлөх бол энд, мөн web-ийн /bagts хуудсанд.
// quota = зэрэг идэвхтэй (шалгалт хүлээж буй + нийтлэгдсэн) зарын дээд тоо
export const PLANS = {
  shop_basic: { label: 'Дэлгүүр Эхлэл', price: 19000, type: 'product', quota: 20 },
  shop_pro: { label: 'Дэлгүүр Про', price: 39000, type: 'product', quota: 50 },
  service_basic: { label: 'Үйлчилгээ Суурь', price: 15000, type: 'service', quota: 3 },
  service_pro: { label: 'Үйлчилгээ Про', price: 29000, type: 'service', quota: 10 },
  breeder: { label: 'Үржүүлэгч', price: 30000, type: 'pet', quota: 10 }
};
export const PLAN_IDS = Object.keys(PLANS);
export const PLAN_MONTHS = [1, 3, 6, 12];

/** Хугацаагаар төлөх дүн: 3–11 сар 10% хямд, 12 сар бүрт 2 сар үнэгүй */
export function planAmount(planId, months) {
  const p = PLANS[planId];
  if (!p || months < 1) return 0;
  if (months >= 12) return p.price * (months - 2 * Math.floor(months / 12));
  if (months >= 3) return Math.round((p.price * months * 0.9) / 100) * 100;
  return p.price * months;
}

/** Нийтэд харуулах багцын жагсаалт, хугацаа бүрийн үнэтэй */
export function planList() {
  return PLAN_IDS.map((id) => ({
    id,
    ...PLANS[id],
    prices: Object.fromEntries(PLAN_MONTHS.map((m) => [m, planAmount(id, m)]))
  }));
}

/** Багцаар оруулсан, одоо хязгаарт тооцогдох зарын тоо (устгасан, зарагдсан, дууссан нь тоологдохгүй) */
export async function subscriptionUsage(client, subscriptionId) {
  const { rows } = await client.query(
    `SELECT count(*)::int AS n FROM listings
     WHERE subscription_id = $1 AND deleted_at IS NULL AND status IN ('pending_review', 'active')`,
    [subscriptionId]
  );
  return rows[0].n;
}

/**
 * Энэ зарыг хамрах идэвхтэй багц. Хязгаар үлдсэн нэгийг нь буцаана.
 * Бүгд дүүрсэн бол { full: true }-тэй сүүлийнхийг, багцгүй бол null.
 */
export async function findSubscriptionFor(client, userId, listingType, category) {
  if (listingType === 'pet' && category === 'adopt') return null; // үрчлэлт үргэлж үнэгүй
  const planIds = PLAN_IDS.filter((id) => PLANS[id].type === listingType);
  if (!planIds.length) return null;
  const { rows } = await client.query(
    `SELECT * FROM subscriptions
     WHERE user_id = $1 AND plan = ANY($2) AND cancelled_at IS NULL AND starts_at <= now() AND expires_at > now()
     ORDER BY expires_at DESC`,
    [userId, planIds]
  );
  let last = null;
  for (const sub of rows) {
    const used = await subscriptionUsage(client, sub.id);
    const plan = PLANS[sub.plan];
    if (used < plan.quota) return { sub, plan, used, full: false };
    last = last || { sub, plan, used, full: true };
  }
  return last;
}

/** Хэрэглэгчийн одоо идэвхтэй бүх багц, ашиглалттай нь */
export async function activeSubscriptions(client, userId) {
  const { rows } = await client.query(
    `SELECT s.*,
       (SELECT count(*)::int FROM listings l
        WHERE l.subscription_id = s.id AND l.deleted_at IS NULL AND l.status IN ('pending_review', 'active')) AS used
     FROM subscriptions s
     WHERE s.user_id = $1 AND s.cancelled_at IS NULL AND s.expires_at > now()
     ORDER BY s.expires_at DESC`,
    [userId]
  );
  return rows;
}

/**
 * Багц идэвхжүүлэх / сунгах. Transaction client дотор дуудна.
 * Ижил багц идэвхтэй байвал хугацааг нь сунгаж, багцын идэвхтэй зарууд хамт сунгагдана.
 * Төлбөрийн мөрийг энэ функц үүсгэхгүй — дуудаж буй газар нь хариуцна.
 */
export async function grantSubscription(client, { userId, planId, months, amount, note = null, adminId = null }) {
  const { rows: existing } = await client.query(
    `SELECT * FROM subscriptions WHERE user_id = $1 AND plan = $2 AND cancelled_at IS NULL AND expires_at > now()
     ORDER BY expires_at DESC LIMIT 1 FOR UPDATE`,
    [userId, planId]
  );
  if (existing[0]) {
    const { rows } = await client.query(
      `UPDATE subscriptions SET expires_at = expires_at + make_interval(months => $1::int),
         amount = amount + $2, note = COALESCE($3, note)
       WHERE id = $4 RETURNING *`,
      [months, amount, note, existing[0].id]
    );
    await client.query(`UPDATE listings SET expires_at = $1, updated_at = now() WHERE subscription_id = $2 AND status = 'active'`, [
      rows[0].expires_at,
      rows[0].id
    ]);
    return rows[0];
  }
  const { rows } = await client.query(
    `INSERT INTO subscriptions (user_id, plan, starts_at, expires_at, amount, note, created_by)
     VALUES ($1, $2, now(), now() + make_interval(months => $3::int), $4, $5, $6) RETURNING *`,
    [userId, planId, months, amount, note, adminId]
  );
  return rows[0];
}