import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { query, tx } from '../db.js';
import { ah, badRequest, notFound, pageParams, referenceCode } from '../lib/http.js';
import { LISTING_STATUSES, LISTING_TYPES, PAID_FRAMES } from '../lib/constants.js';
import { getSettings, updateSettings } from '../lib/settings.js';
import { PLANS, PLAN_IDS, planAmount } from '../lib/plans.js';
import { toListing, toLostFound, toPayment, toSubscription } from '../lib/mappers.js';
import { approveListing, rejectListing } from '../lib/review.js';
import { requireAdmin } from '../middleware/auth.js';

const router = Router();
router.use(requireAdmin);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const checkId = (id) => {
  if (!UUID.test(id)) throw notFound();
};

// ---------- Dashboard ----------
router.get(
  '/stats',
  ah(async (_req, res) => {
    const { rows } = await query(`
      SELECT
        (SELECT count(*)::int FROM users) AS users,
        (SELECT count(*)::int FROM users WHERE created_at > now() - interval '7 days') AS new_users_week,
        (SELECT count(*)::int FROM listings WHERE deleted_at IS NULL AND status = 'active' AND expires_at > now()) AS active_listings,
        (SELECT count(*)::int FROM listings WHERE deleted_at IS NULL AND status = 'active' AND expires_at > now() AND frame = ANY($1)) AS paid_frame_listings,
        (SELECT count(*)::int FROM payments WHERE status = 'pending') AS pending_payments,
        (SELECT count(*)::int FROM listings WHERE deleted_at IS NULL AND status = 'pending_review') AS pending_reviews,
        (SELECT count(*)::int FROM payments WHERE status = 'pending' AND kind = 'renew') AS pending_renewals,
        (SELECT count(*)::int FROM subscriptions WHERE cancelled_at IS NULL AND expires_at > now()) AS active_subscriptions,
        (SELECT count(*)::int FROM subscriptions WHERE cancelled_at IS NULL AND expires_at > now() AND expires_at < now() + interval '3 days') AS expiring_subscriptions,
        (SELECT COALESCE(sum(amount), 0)::int FROM payments WHERE status = 'confirmed'
           AND confirmed_at >= date_trunc('month', now())) AS revenue_month,
        (SELECT COALESCE(sum(amount), 0)::int FROM payments WHERE status = 'confirmed') AS revenue_total,
        (SELECT count(*)::int FROM lost_found WHERE deleted_at IS NULL AND status = 'active') AS active_lost_found
    `, [PAID_FRAMES]);
    const { rows: byType } = await query(
      `SELECT type, count(*)::int AS n FROM listings WHERE deleted_at IS NULL AND status = 'active' AND expires_at > now() GROUP BY type`
    );
    const { rows: daily } = await query(`
      SELECT to_char(d, 'MM-DD') AS day,
        COALESCE((SELECT sum(amount)::int FROM payments p WHERE p.status = 'confirmed' AND p.confirmed_at::date = d::date), 0) AS revenue,
        (SELECT count(*)::int FROM listings l WHERE l.created_at::date = d::date) AS listings
      FROM generate_series(current_date - 13, current_date, interval '1 day') d ORDER BY d`);
    res.json({ ...rows[0], byType, daily });
  })
);

// ---------- Төлбөр ----------
router.get(
  '/payments',
  ah(async (req, res) => {
    const { page, limit, offset } = pageParams(req.query, 20, 100);
    const status = ['pending', 'confirmed', 'rejected'].includes(req.query.status) ? req.query.status : null;
    const params = [];
    let where = 'TRUE';
    if (status) {
      params.push(status);
      where = `p.status = $1`;
    }
    if (typeof req.query.q === 'string' && req.query.q.trim()) {
      params.push(`%${req.query.q.trim()}%`);
      where += ` AND (p.reference_code ILIKE $${params.length} OR u.phone ILIKE $${params.length})`;
    }
    const base = `FROM payments p JOIN users u ON u.id = p.user_id LEFT JOIN listings l ON l.id = p.listing_id WHERE ${where}`;
    const [{ rows }, { rows: c }] = await Promise.all([
      query(
        `SELECT p.*, u.name AS user_name, u.phone AS user_phone,
           COALESCE(l.title, p.breakdown->0->>'label') AS listing_title ${base}
         ORDER BY p.created_at DESC LIMIT ${limit} OFFSET ${offset}`,
        params
      ),
      query(`SELECT count(*)::int AS n ${base}`, params)
    ]);
    res.json({ items: rows.map(toPayment), total: c[0].n, page, pages: Math.max(1, Math.ceil(c[0].n / limit)) });
  })
);

// Төлбөр батлах → зар идэвхжинэ / сунгагдана
router.post(
  '/payments/:id/confirm',
  ah(async (req, res) => {
    checkId(req.params.id);
    const settings = await getSettings();
    const days = String(Number(settings.listing_days) || 30);
    const payment = await tx(async (client) => {
      const { rows } = await client.query('SELECT * FROM payments WHERE id = $1 FOR UPDATE', [req.params.id]);
      const p = rows[0];
      if (!p) throw notFound('Төлбөр олдсонгүй');
      if (p.status !== 'pending') throw badRequest('Энэ төлбөр аль хэдийн шийдэгдсэн');
      const { rows: updated } = await client.query(
        `UPDATE payments SET status = 'confirmed', confirmed_by = $1, confirmed_at = now() WHERE id = $2 RETURNING *`,
        [req.admin.id, p.id]
      );
      if (p.listing_id) {
        if (p.kind === 'new') {
          const { rows: l } = await client.query('SELECT status FROM listings WHERE id = $1', [p.listing_id]);
          if (l[0]?.status === 'pending_review') await approveListing(client, p.listing_id, req.admin.id, days);
        } else if (p.kind === 'renew') {
          await client.query(
            `UPDATE listings SET status = 'active',
               expires_at = GREATEST(COALESCE(expires_at, now()), now()) + make_interval(days => $1::int), updated_at = now()
             WHERE id = $2 AND status IN ('active', 'expired')`,
            [days, p.listing_id]
          );
        }
      }
      return updated[0];
    });
    res.json({ payment: toPayment(payment) });
  })
);

router.post(
  '/payments/:id/reject',
  ah(async (req, res) => {
    checkId(req.params.id);
    const note = z.string().trim().max(300).optional().parse(req.body?.note);
    const { rows } = await query(
      `UPDATE payments SET status = 'rejected', note = $1, confirmed_by = $2, confirmed_at = now()
       WHERE id = $3 AND status = 'pending' RETURNING *`,
      [note || null, req.admin.id, req.params.id]
    );
    if (!rows[0]) throw badRequest('Төлбөр олдсонгүй эсвэл аль хэдийн шийдэгдсэн');
    res.json({ payment: toPayment(rows[0]) });
  })
);

// ---------- Зарууд ----------
router.get(
  '/listings',
  ah(async (req, res) => {
    const { page, limit, offset } = pageParams(req.query, 20, 100);
    const where = [req.query.status === 'deleted' ? 'l.deleted_at IS NOT NULL' : 'l.deleted_at IS NULL'];
    const params = [];
    if (LISTING_STATUSES.includes(req.query.status)) {
      params.push(req.query.status);
      where.push(`l.status = $${params.length}`);
    }
    if (LISTING_TYPES.includes(req.query.type)) {
      params.push(req.query.type);
      where.push(`l.type = $${params.length}`);
    }
    if (typeof req.query.q === 'string' && req.query.q.trim()) {
      params.push(`%${req.query.q.trim()}%`);
      where.push(`(l.title ILIKE $${params.length} OR u.phone ILIKE $${params.length})`);
    }
    const w = where.join(' AND ');
    const [{ rows }, { rows: c }] = await Promise.all([
      query(
        `SELECT l.*, u.name AS seller_name, u.phone AS seller_phone,
           (SELECT url FROM listing_images i WHERE i.listing_id = l.id ORDER BY sort LIMIT 1) AS cover
         FROM listings l JOIN users u ON u.id = l.user_id WHERE ${w}
         ORDER BY COALESCE(l.deleted_at, l.created_at) DESC LIMIT ${limit} OFFSET ${offset}`,
        params
      ),
      query(`SELECT count(*)::int AS n FROM listings l JOIN users u ON u.id = l.user_id WHERE ${w}`, params)
    ]);
    res.json({ items: rows.map((r) => toListing(r)), total: c[0].n, page, pages: Math.max(1, Math.ceil(c[0].n / limit)) });
  })
);

router.get(
  '/listings/:id',
  ah(async (req, res) => {
    checkId(req.params.id);
    const { rows } = await query(
      `SELECT l.*, u.name AS seller_name, u.phone AS seller_phone FROM listings l JOIN users u ON u.id = l.user_id WHERE l.id = $1`,
      [req.params.id]
    );
    if (!rows[0]) throw notFound();
    const { rows: images } = await query('SELECT url, public_id FROM listing_images WHERE listing_id = $1 ORDER BY sort', [
      req.params.id
    ]);
    const { rows: pays } = await query('SELECT * FROM payments WHERE listing_id = $1 ORDER BY created_at DESC', [req.params.id]);
    res.json({ listing: toListing(rows[0], images), payments: pays.map(toPayment) });
  })
);

router.post(
  '/listings/:id/status',
  ah(async (req, res) => {
    checkId(req.params.id);
    const body = z
      .object({ status: z.enum(['active', 'rejected', 'expired', 'sold']), reason: z.string().trim().max(300).optional() })
      .parse(req.body);
    const settings = await getSettings();
    const days = String(Number(settings.listing_days) || 30);
    const { rows } = await query(
      `UPDATE listings SET status = $1,
         reject_reason = CASE WHEN $1 = 'rejected' THEN $2 ELSE reject_reason END,
         expires_at = CASE WHEN $1 = 'active' AND (expires_at IS NULL OR expires_at < now())
                           THEN now() + make_interval(days => $3::int) ELSE expires_at END,
         updated_at = now()
       WHERE id = $4 RETURNING *`,
      [body.status, body.reason || null, days, req.params.id]
    );
    if (!rows[0]) throw notFound();
    res.json({ listing: toListing(rows[0]) });
  })
);

router.post(
  '/listings/:id/approve',
  ah(async (req, res) => {
    checkId(req.params.id);
    const settings = await getSettings();
    const days = Number(settings.listing_days) || 30;
    const listing = await tx((client) => approveListing(client, req.params.id, req.admin.id, days));
    res.json({ listing: toListing(listing) });
  })
);

router.post(
  '/listings/:id/reject',
  ah(async (req, res) => {
    checkId(req.params.id);
    const reason = z.string().trim().max(300).optional().parse(req.body?.reason);
    const listing = await tx((client) => rejectListing(client, req.params.id, req.admin.id, reason));
    res.json({ listing: toListing(listing) });
  })
);

router.get(
  '/requests',
  ah(async (req, res) => {
    const params = [];
    let where = `l.deleted_at IS NULL AND l.status = 'pending_review'`;
    if (LISTING_TYPES.includes(req.query.type)) {
      params.push(req.query.type);
      where += ` AND l.type = $1`;
    }
    const { rows } = await query(
      `SELECT l.*, u.name AS seller_name, u.phone AS seller_phone,
         (SELECT count(*)::int FROM listings x WHERE x.user_id = l.user_id AND x.status = 'active') AS seller_active
       FROM listings l JOIN users u ON u.id = l.user_id WHERE ${where}
       ORDER BY l.updated_at ASC LIMIT 100`,
      params
    );
    const ids = rows.map((r) => r.id);
    const [{ rows: imgs }, { rows: pays }] = ids.length
      ? await Promise.all([
          query('SELECT listing_id, url, public_id FROM listing_images WHERE listing_id = ANY($1) ORDER BY sort', [ids]),
          query(`SELECT * FROM payments WHERE listing_id = ANY($1) AND status = 'pending' AND kind = 'new'`, [ids])
        ])
      : [{ rows: [] }, { rows: [] }];
    const items = rows.map((r) => ({
      ...toListing(
        r,
        imgs.filter((i) => i.listing_id === r.id)
      ),
      isReReview: Boolean(r.reviewed_at),
      sellerActiveCount: r.seller_active,
      payment: toPayment(pays.find((p) => p.listing_id === r.id)) || null
    }));
    res.json({ items });
  })
);

router.delete(
  '/listings/:id',
  ah(async (req, res) => {
    checkId(req.params.id);
    const { rowCount } = await query(
      `UPDATE listings SET deleted_at = now(), deleted_by = 'admin', updated_at = now() WHERE id = $1 AND deleted_at IS NULL`,
      [req.params.id]
    );
    if (!rowCount) throw notFound();
    await query(
      `UPDATE payments SET status = 'rejected', note = 'Админ зарыг устгасан', confirmed_by = $1, confirmed_at = now()
       WHERE listing_id = $2 AND status = 'pending'`,
      [req.admin.id, req.params.id]
    );
    res.json({ ok: true });
  })
);

router.post(
  '/listings/:id/restore',
  ah(async (req, res) => {
    checkId(req.params.id);
    const { rows } = await query(
      `UPDATE listings SET deleted_at = NULL, deleted_by = NULL, updated_at = now() WHERE id = $1 AND deleted_at IS NOT NULL RETURNING *`,
      [req.params.id]
    );
    if (!rows[0]) throw notFound();
    res.json({ listing: toListing(rows[0]) });
  })
);

// ---------- Хэрэглэгчид ----------
router.get(
  '/users',
  ah(async (req, res) => {
    const { page, limit, offset } = pageParams(req.query, 20, 100);
    const params = [];
    let where = 'TRUE';
    if (typeof req.query.q === 'string' && req.query.q.trim()) {
      params.push(`%${req.query.q.trim()}%`);
      where = `(u.name ILIKE $1 OR u.phone ILIKE $1)`;
    }
    const [{ rows }, { rows: c }] = await Promise.all([
      query(
        `SELECT u.*,
           (SELECT count(*)::int FROM listings l WHERE l.user_id = u.id) AS listings_count,
           (SELECT COALESCE(sum(amount), 0)::int FROM payments p WHERE p.user_id = u.id AND p.status = 'confirmed') AS paid_total,
           (SELECT json_build_object('id', s.id, 'plan', s.plan, 'expiresAt', s.expires_at)
              FROM subscriptions s WHERE s.user_id = u.id AND s.cancelled_at IS NULL AND s.expires_at > now()
              ORDER BY s.expires_at DESC LIMIT 1) AS subscription
         FROM users u WHERE ${where} ORDER BY u.created_at DESC LIMIT ${limit} OFFSET ${offset}`,
        params
      ),
      query(`SELECT count(*)::int AS n FROM users u WHERE ${where}`, params)
    ]);
    res.json({
      items: rows.map((u) => ({
        id: u.id,
        name: u.name,
        phone: u.phone,
        isBlocked: u.is_blocked,
        createdAt: u.created_at,
        lastLoginAt: u.last_login_at,
        listingsCount: u.listings_count,
        paidTotal: u.paid_total,
        subscription: u.subscription ? { ...u.subscription, planLabel: PLANS[u.subscription.plan]?.label ?? u.subscription.plan } : null
      })),
      total: c[0].n,
      page,
      pages: Math.max(1, Math.ceil(c[0].n / limit))
    });
  })
);

router.post(
  '/users/:id/block',
  ah(async (req, res) => {
    checkId(req.params.id);
    const blocked = z.boolean().parse(req.body?.blocked);
    const { rowCount } = await query('UPDATE users SET is_blocked = $1 WHERE id = $2', [blocked, req.params.id]);
    if (!rowCount) throw notFound();
    if (blocked) {
      await query(`UPDATE listings SET status = 'rejected', reject_reason = 'Бүртгэл хаагдсан' WHERE user_id = $1 AND status IN ('active', 'pending_review')`, [
        req.params.id
      ]);
      await query(`UPDATE lost_found SET status = 'hidden' WHERE user_id = $1 AND status = 'active'`, [req.params.id]);
    }
    res.json({ ok: true });
  })
);

// ---------- Багц (гараар идэвхжүүлэх) ----------
router.get(
  '/plans',
  ah(async (_req, res) => {
    res.json({
      plans: PLAN_IDS.map((id) => ({
        id,
        ...PLANS[id],
        prices: { 1: planAmount(id, 1), 3: planAmount(id, 3), 6: planAmount(id, 6), 12: planAmount(id, 12) }
      }))
    });
  })
);

router.get(
  '/users/:id/subscriptions',
  ah(async (req, res) => {
    checkId(req.params.id);
    const { rows } = await query(
      `SELECT s.*,
         (SELECT count(*)::int FROM listings l
          WHERE l.subscription_id = s.id AND l.deleted_at IS NULL AND l.status IN ('pending_review', 'active')) AS used
       FROM subscriptions s WHERE s.user_id = $1 ORDER BY s.created_at DESC LIMIT 50`,
      [req.params.id]
    );
    res.json({ items: rows.map(toSubscription) });
  })
);

router.post(
  '/users/:id/subscriptions',
  ah(async (req, res) => {
    checkId(req.params.id);
    const body = z
      .object({
        plan: z.enum(PLAN_IDS),
        months: z.number().int().min(1).max(24),
        amount: z.number().int().min(0).max(100_000_000).optional(),
        note: z.string().trim().max(300).optional()
      })
      .parse(req.body);
    const amount = body.amount ?? planAmount(body.plan, body.months);
    const plan = PLANS[body.plan];

    const sub = await tx(async (client) => {
      const { rows: u } = await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [req.params.id]);
      if (!u[0]) throw notFound('Хэрэглэгч олдсонгүй');

      const { rows: existing } = await client.query(
        `SELECT * FROM subscriptions WHERE user_id = $1 AND plan = $2 AND cancelled_at IS NULL AND expires_at > now()
         ORDER BY expires_at DESC LIMIT 1 FOR UPDATE`,
        [req.params.id, body.plan]
      );

      let row;
      if (existing[0]) {
        const { rows } = await client.query(
          `UPDATE subscriptions SET expires_at = expires_at + make_interval(months => $1::int),
             amount = amount + $2, note = COALESCE($3, note)
           WHERE id = $4 RETURNING *`,
          [body.months, amount, body.note || null, existing[0].id]
        );
        row = rows[0];
        await client.query(`UPDATE listings SET expires_at = $1, updated_at = now() WHERE subscription_id = $2 AND status = 'active'`, [
          row.expires_at,
          row.id
        ]);
      } else {
        const { rows } = await client.query(
          `INSERT INTO subscriptions (user_id, plan, starts_at, expires_at, amount, note, created_by)
           VALUES ($1, $2, now(), now() + make_interval(months => $3::int), $4, $5, $6) RETURNING *`,
          [req.params.id, body.plan, body.months, amount, body.note || null, req.admin.id]
        );
        row = rows[0];
      }

      if (amount > 0) {
        await client.query(
          `INSERT INTO payments (user_id, listing_id, kind, amount, breakdown, reference_code, status, note, confirmed_by, confirmed_at)
           VALUES ($1, NULL, 'subscription', $2, $3::jsonb, $4, 'confirmed', $5, $6, now())`,
          [
            req.params.id,
            amount,
            JSON.stringify([{ label: `Багц: ${plan.label} · ${body.months} сар`, amount }]),
            referenceCode(),
            body.note || null,
            req.admin.id
          ]
        );
      }
      return row;
    });
    res.status(201).json({ subscription: toSubscription(sub) });
  })
);

router.post(
  '/subscriptions/:id/cancel',
  ah(async (req, res) => {
    checkId(req.params.id);
    const sub = await tx(async (client) => {
      const { rows } = await client.query(
        `UPDATE subscriptions SET cancelled_at = now() WHERE id = $1 AND cancelled_at IS NULL RETURNING *`,
        [req.params.id]
      );
      if (!rows[0]) throw badRequest('Багц олдсонгүй эсвэл аль хэдийн цуцлагдсан');
      await client.query(
        `UPDATE listings SET status = 'expired', expires_at = now(), updated_at = now() WHERE subscription_id = $1 AND status = 'active'`,
        [req.params.id]
      );
      return rows[0];
    });
    res.json({ subscription: toSubscription(sub) });
  })
);

// ---------- Алга болсон / олдсон ----------
router.get(
  '/lost-found',
  ah(async (req, res) => {
    const { page, limit, offset } = pageParams(req.query, 20, 100);
    const params = [];
    let where = 'lf.deleted_at IS NULL';
    if (['active', 'resolved', 'hidden'].includes(req.query.status)) {
      params.push(req.query.status);
      where += ' AND lf.status = $1';
    }
    const [{ rows }, { rows: c }] = await Promise.all([
      query(
        `SELECT lf.*, u.name AS user_name,
           (SELECT count(*)::int FROM lost_found_sightings s WHERE s.lost_found_id = lf.id) AS sightings_count
         FROM lost_found lf JOIN users u ON u.id = lf.user_id WHERE ${where}
         ORDER BY lf.created_at DESC LIMIT ${limit} OFFSET ${offset}`,
        params
      ),
      query(`SELECT count(*)::int AS n FROM lost_found lf WHERE ${where}`, params)
    ]);
    res.json({ items: rows.map(toLostFound), total: c[0].n, page, pages: Math.max(1, Math.ceil(c[0].n / limit)) });
  })
);

router.post(
  '/lost-found/:id/status',
  ah(async (req, res) => {
    checkId(req.params.id);
    const status = z.enum(['active', 'resolved', 'hidden']).parse(req.body?.status);
    const { rowCount } = await query('UPDATE lost_found SET status = $1 WHERE id = $2', [status, req.params.id]);
    if (!rowCount) throw notFound();
    res.json({ ok: true });
  })
);

// ---------- Тохиргоо ----------
router.get(
  '/settings',
  ah(async (_req, res) => res.json({ settings: await getSettings() }))
);

const money = z.number().int().min(0).max(100_000_000);
router.put(
  '/settings',
  ah(async (req, res) => {
    const body = z
      .object({
        listing_price: money.optional(),
        listing_price_low: money.optional(),
        low_price_threshold: money.optional(),
        product_price: money.optional(),
        service_price: money.optional(),
        listing_days: z.number().int().min(1).max(365).optional(),
        adopt_price: money.optional(),
        adopt_max_active: z.number().int().min(1).max(50).optional(),
        first_listing_free: z.boolean().optional(),
        frame_prices: z.record(z.enum(PAID_FRAMES), money).optional(),
        bank_info: z
          .object({
            bank: z.string().trim().max(60),
            account: z.string().trim().max(40),
            holder: z.string().trim().max(80),
            note: z.string().trim().max(300).default('')
          })
          .optional()
      })
      .parse(req.body);
    res.json({ settings: await updateSettings(body) });
  })
);

router.post(
  '/password',
  ah(async (req, res) => {
    const body = z
      .object({ current: z.string().min(1), next: z.string().min(8, 'Шинэ нууц үг 8-аас дээш тэмдэгттэй байна') })
      .parse(req.body);
    const { rows } = await query('SELECT password_hash FROM admins WHERE id = $1', [req.admin.id]);
    if (!(await bcrypt.compare(body.current, rows[0].password_hash))) throw badRequest('Одоогийн нууц үг буруу');
    await query('UPDATE admins SET password_hash = $1 WHERE id = $2', [await bcrypt.hash(body.next, 10), req.admin.id]);
    res.json({ ok: true });
  })
);

export default router;