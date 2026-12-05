import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { query, tx } from '../db.js';
import { ah, badRequest, notFound, forbidden, pageParams } from '../lib/http.js';
import { ANIMALS, DISTRICTS, PHONE_REGEX } from '../lib/constants.js';
import { toLostFound } from '../lib/mappers.js';
import { requireUser, optionalUser } from '../middleware/auth.js';
import { notifyLostFound } from '../lib/notify.js';

const router = Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const sightingLimiter = rateLimit({ windowMs: 60 * 60_000, limit: 20, standardHeaders: true, legacyHeaders: false });

const createSchema = z.object({
  kind: z.enum(['lost', 'found']),
  animal: z.enum(ANIMALS, { errorMap: () => ({ message: 'Амьтны төрлөө сонгоно уу' }) }),
  petName: z.string().trim().max(40).optional().nullable(),
  description: z.string().trim().max(2000).default(''),
  district: z.enum(DISTRICTS, { errorMap: () => ({ message: 'Дүүрэг сонгоно уу' }) }),
  locationText: z.string().trim().min(3, 'Хаана алга болсон/олдсоноо бичнэ үү').max(200),
  lat: z.number().min(-90).max(90).nullable().optional(),
  lng: z.number().min(-180).max(180).nullable().optional(),
  eventDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Огноо оруулна уу'),
  contactPhone: z.string().trim().regex(PHONE_REGEX, 'Утасны дугаар 8 оронтой байна'),
  imagePublicId: z.string().min(1).nullable().optional()
});

async function getOwned(id, userId) {
  if (!UUID.test(id)) throw notFound();
  const { rows } = await query('SELECT * FROM lost_found WHERE id = $1 AND deleted_at IS NULL', [id]);
  if (!rows[0]) throw notFound();
  if (rows[0].user_id !== userId) throw forbidden();
  return rows[0];
}

router.get(
  '/',
  ah(async (req, res) => {
    const q = req.query;
    const { page, limit, offset } = pageParams(q, 12);
    const where = [`status = 'active'`, 'deleted_at IS NULL'];
    const params = [];
    if (q.kind === 'lost' || q.kind === 'found') {
      params.push(q.kind);
      where.push(`kind = $${params.length}`);
    }
    if (ANIMALS.includes(q.animal)) {
      params.push(q.animal);
      where.push(`animal = $${params.length}`);
    }
    if (DISTRICTS.includes(q.district)) {
      params.push(q.district);
      where.push(`district = $${params.length}`);
    }
    const w = where.join(' AND ');
    const [{ rows }, { rows: c }] = await Promise.all([
      query(`SELECT * FROM lost_found WHERE ${w} ORDER BY created_at DESC LIMIT ${limit} OFFSET ${offset}`, params),
      query(`SELECT count(*)::int AS n FROM lost_found WHERE ${w}`, params)
    ]);
    res.json({ items: rows.map(toLostFound), total: c[0].n, page, pages: Math.max(1, Math.ceil(c[0].n / limit)) });
  })
);

router.get(
  '/mine',
  requireUser,
  ah(async (req, res) => {
    const { rows } = await query(
      `SELECT lf.*, (SELECT count(*)::int FROM lost_found_sightings s WHERE s.lost_found_id = lf.id) AS sightings_count
       FROM lost_found lf WHERE user_id = $1 AND deleted_at IS NULL ORDER BY created_at DESC`,
      [req.user.id]
    );
    res.json({ items: rows.map(toLostFound) });
  })
);

router.get(
  '/:id',
  optionalUser,
  ah(async (req, res) => {
    if (!UUID.test(req.params.id)) throw notFound();
    const { rows } = await query('SELECT * FROM lost_found WHERE id = $1 AND deleted_at IS NULL', [req.params.id]);
    const row = rows[0];
    const isOwner = req.user?.id === row?.user_id;
    if (!row || (row.status === 'hidden' && !isOwner)) throw notFound();
    res.json({ item: { ...toLostFound(row), isOwner } });
  })
);

// Алга болсон/олдсон зар — үргэлж үнэгүй, шууд нийтлэгдэнэ
router.post(
  '/',
  requireUser,
  ah(async (req, res) => {
    const data = createSchema.parse(req.body);
    const row = await tx(async (client) => {
      let imageUrl = null;
      if (data.imagePublicId) {
        const { rows: up } = await client.query(
          'UPDATE uploads SET used = true WHERE public_id = $1 AND user_id = $2 AND used = false RETURNING url',
          [data.imagePublicId, req.user.id]
        );
        if (!up[0]) throw badRequest('Зургийн мэдээлэл буруу байна. Дахин upload хийнэ үү.');
        imageUrl = up[0].url;
      }
      const { rows } = await client.query(
        `INSERT INTO lost_found (user_id, kind, animal, pet_name, description, district, location_text, lat, lng,
           event_date, contact_phone, image_url, image_public_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
        [
          req.user.id,
          data.kind,
          data.animal,
          data.petName || null,
          data.description,
          data.district,
          data.locationText,
          data.lat ?? null,
          data.lng ?? null,
          data.eventDate,
          data.contactPhone,
          imageUrl,
          data.imagePublicId || null
        ]
      );
      return rows[0];
    });
    notifyLostFound(row, req.user);
    res.status(201).json({ item: toLostFound(row) });
  })
);

// Олдсон/шийдэгдсэн
router.post(
  '/:id/resolve',
  requireUser,
  ah(async (req, res) => {
    const row = await getOwned(req.params.id, req.user.id);
    await query(`UPDATE lost_found SET status = 'resolved' WHERE id = $1`, [row.id]);
    res.json({ ok: true });
  })
);

// "Би харсан" — нэвтрээгүй хүн ч илгээж болно
router.post(
  '/:id/sightings',
  sightingLimiter,
  optionalUser,
  ah(async (req, res) => {
    if (!UUID.test(req.params.id)) throw notFound();
    const data = z
      .object({
        message: z.string().trim().min(5, 'Хаана, хэзээ харснаа бичнэ үү').max(500),
        phone: z.preprocess((v) => (v === '' ? undefined : v), z.string().trim().regex(PHONE_REGEX, 'Утасны дугаар 8 оронтой').optional())
      })
      .parse(req.body);
    const { rows } = await query(`SELECT id FROM lost_found WHERE id = $1 AND status = 'active' AND deleted_at IS NULL`, [req.params.id]);
    if (!rows[0]) throw notFound();
    await query('INSERT INTO lost_found_sightings (lost_found_id, user_id, message, phone) VALUES ($1,$2,$3,$4)', [
      req.params.id,
      req.user?.id || null,
      data.message,
      data.phone || req.user?.phone || null
    ]);
    res.status(201).json({ ok: true });
  })
);

// Зөвхөн эзэн нь харна
router.get(
  '/:id/sightings',
  requireUser,
  ah(async (req, res) => {
    const row = await getOwned(req.params.id, req.user.id);
    const { rows } = await query('SELECT id, message, phone, created_at FROM lost_found_sightings WHERE lost_found_id = $1 ORDER BY created_at DESC', [
      row.id
    ]);
    res.json({ items: rows.map((r) => ({ id: r.id, message: r.message, phone: r.phone, createdAt: r.created_at })) });
  })
);

router.delete(
  '/:id',
  requireUser,
  ah(async (req, res) => {
    const row = await getOwned(req.params.id, req.user.id);
    // Soft delete
    await query('UPDATE lost_found SET deleted_at = now() WHERE id = $1', [row.id]);
    res.json({ ok: true });
  })
);

export default router;
