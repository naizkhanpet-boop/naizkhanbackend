import { badRequest, notFound } from './http.js';

/**
 * Админ зарыг батлах. Transaction client дотор дуудна.
 * - Хүлээгдэж буй "new" төлбөр байвал хамт баталгаажуулна
 * - Багцаар оруулсан зар → багц дуусах хүртэл идэвхтэй
 * - Бусад: хугацаа байхгүй/дууссан бол одооноос `days` хоног
 *   (Идэвхтэй байхдаа засагдаад дахин шалгалтад орсон зарын үлдсэн хугацаа хадгалагдана.)
 */
export async function approveListing(client, listingId, adminId, days) {
  const { rows } = await client.query('SELECT * FROM listings WHERE id = $1 FOR UPDATE', [listingId]);
  const listing = rows[0];
  if (!listing) throw notFound('Зар олдсонгүй');
  if (listing.status !== 'pending_review') throw badRequest('Энэ зар шалгалт хүлээгээгүй байна');

  let until = null;
  if (listing.subscription_id) {
    const { rows: s } = await client.query(
      'SELECT expires_at FROM subscriptions WHERE id = $1 AND cancelled_at IS NULL AND expires_at > now()',
      [listing.subscription_id]
    );
    until = s[0]?.expires_at || null;
  }

  await client.query(
    `UPDATE payments SET status = 'confirmed', confirmed_by = $1, confirmed_at = now()
     WHERE listing_id = $2 AND kind = 'new' AND status = 'pending'`,
    [adminId, listingId]
  );
  const { rows: updated } = await client.query(
    `UPDATE listings SET status = 'active', reject_reason = NULL, reviewed_at = now(), updated_at = now(),
       expires_at = CASE
         WHEN $3::timestamptz IS NOT NULL THEN $3::timestamptz
         WHEN expires_at IS NULL OR expires_at < now() THEN now() + make_interval(days => $1::int)
         ELSE expires_at END
     WHERE id = $2 RETURNING *`,
    [days, listingId, until]
  );
  return updated[0];
}

/** Админ зарыг татгалзах. Хүлээгдэж буй "new" төлбөр мөн татгалзагдана. */
export async function rejectListing(client, listingId, adminId, reason) {
  const { rows } = await client.query(
    `UPDATE listings SET status = 'rejected', reject_reason = $1, reviewed_at = now(), updated_at = now()
     WHERE id = $2 AND status = 'pending_review' RETURNING *`,
    [reason || 'Дүрэмд нийцээгүй', listingId]
  );
  if (!rows[0]) throw badRequest('Зар олдсонгүй эсвэл шалгалт хүлээгээгүй байна');
  await client.query(
    `UPDATE payments SET status = 'rejected', note = $1, confirmed_by = $2, confirmed_at = now()
     WHERE listing_id = $3 AND kind = 'new' AND status = 'pending'`,
    [`Зар татгалзсан: ${reason || 'Дүрэмд нийцээгүй'}`, adminId, listingId]
  );
  return rows[0];
}