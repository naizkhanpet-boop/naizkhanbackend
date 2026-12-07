import { Router } from 'express';
import { z } from 'zod';
import { query, tx } from '../db.js';
import { ah, badRequest, notFound, forbidden, pageParams, referenceCode } from '../lib/http.js';
import {
  ALL_FRAMES,
  ANIMALS,
  CATEGORIES,
  DISTRICTS,
  LISTING_TYPES,
  MAX_IMAGES,
  PAID_FRAMES,
  PHONE_REGEX
} from '../lib/constants.js';
import { countOpenAdopts, getSettings, isFirstFreeEligible, priceFor } from '../lib/settings.js';
import { activeSubscriptions, findSubscriptionFor } from '../lib/plans.js';
import { toListing, toPayment, toSubscription } from '../lib/mappers.js';
import { destroyImages } from '../lib/cloudinary.js';
import { requireUser, optionalUser } from '../middleware/auth.js';
import { notifyEditedListing, notifyNewListing, notifyRenewal } from '../lib/notify.js';

const router = Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const nullableInt = (min, max) =>
  z.preprocess(
    (v) => (v === '' || v === null || v === undefined ? null : Number(v)),
    z.number({ invalid_type_error: 'Тоо оруулна уу' }).int('Бүхэл тоо оруулна уу').min(min).max(max).nullable()
  );
const nullableText = (max) =>
  z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? null : v), z.string().trim().max(max).nullable().optional());

// ---------- Бараа / үйлчилгээний нэмэлт талбарууд (attrs JSONB) ----------
const productAttrs = z
  .object({
    condition: z.enum(['new', 'like_new', 'used']).default('new'),
    forAnimal: z.enum([...ANIMALS, 'all']).default('all'),
    sellerType: z.enum(['individual', 'shop']).default('individual'),
    delivery: z.boolean().default(false),
    negotiable: z.boolean().default(false)
  })
  .strip();

const serviceAttrs = z
  .object({
    tags: z.array(z.string().trim().min(1).max(30)).max(10, 'Хамгийн ихдээ 10 үйлчилгээ').default([]),
    hours: z.string().trim().max(60).default(''),
    address: z.string().trim().max(200).default(''),
    byAppointment: z.boolean().default(false),
    homeVisit: z.boolean().default(false),
    emergency: z.boolean().default(false)
  })
  .strip();

function parseAttrs(type, raw) {
  if (type === 'product') return productAttrs.parse(raw || {});
  if (type === 'service') return serviceAttrs.parse(raw || {});
  return {};
}

const fields = {
  animal: z.enum(ANIMALS).nullable().optional(),
  title: z.string().trim().min(3, 'Гарчиг 3-аас дээш тэмдэгттэй байна').max(80, 'Гарчиг 80 тэмдэгтээс ихгүй'),
  description: z.string().trim().max(3000, 'Тайлбар хэт урт байна').default(''),
  breed: nullableText(60),
  ageMonths: nullableInt(0, 400).optional(),
  gender: z.enum(['male', 'female']).nullable().optional(),
  vaccinated: z.boolean().default(false),
  hasDocuments: z.boolean().default(false),
  price: nullableInt(0, 1_000_000_000).optional(),
  district: z.enum(DISTRICTS, { errorMap: () => ({ message: 'Дүүрэг сонгоно уу' }) }),
  contactPhone: z.string().trim().regex(PHONE_REGEX, 'Холбоо барих утас 8 оронтой байна'),
  images: z.array(z.string().min(1)).max(MAX_IMAGES, `Хамгийн ихдээ ${MAX_IMAGES} зураг`),
  attrs: z.record(z.unknown()).optional()
};

const createSchema = z
  .object({
    type: z.enum(LISTING_TYPES),
    category: z.string(),
    frame: z.enum(ALL_FRAMES).default('paw'),
    ...fields
  })
  .superRefine((v, ctx) => {
    if (!CATEGORIES[v.type].includes(v.category)) {
      ctx.addIssue({ code: 'custom', path: ['category'], message: 'Ангилал буруу байна' });
    }
    if (v.type === 'pet' && !v.animal) {
      ctx.addIssue({ code: 'custom', path: ['animal'], message: 'Амьтны төрлөө сонгоно уу' });
    }
    if (v.type === 'pet' && v.images.length < 1) {
      ctx.addIssue({ code: 'custom', path: ['images'], message: 'Дор хаяж 1 бодит зураг оруулна уу' });
    }
    const isAdopt = v.type === 'pet' && v.category === 'adopt';
    const negotiable = v.type === 'product' && v.attrs?.negotiable === true;
    if (!isAdopt && v.type !== 'service' && !negotiable && (v.price === null || v.price === undefined)) {
      ctx.addIssue({ code: 'custom', path: ['price'], message: 'Үнээ оруулна уу' });
    }
  });

const updateSchema = z.object({ ...fields, images: fields.images.optional() }).partial();

const quoteSchema = z.object({
  type: z.enum(LISTING_TYPES),
  category: z.string(),
  frame: z.enum(ALL_FRAMES).default('paw'),
  price: nullableInt(0, 1_000_000_000).optional()
});

// Устгагдаагүй зарууд л
const ALIVE = 'l.deleted_at IS NULL';

const LIST_SELECT = `
  SELECT l.*, u.name AS seller_name,
    (SELECT url FROM listing_images i WHERE i.listing_id = l.id ORDER BY sort LIMIT 1) AS cover
  FROM listings l JOIN users u ON u.id = l.user_id`;

async function imagesFor(listingId, client = { query }) {
  const { rows } = await client.query('SELECT url, public_id FROM listing_images WHERE listing_id = $1 ORDER BY sort', [listingId]);
  return rows;
}

async function getOwnedListing(id, userId) {
  if (!UUID.test(id)) throw notFound('Зар олдсонгүй');
  const { rows } = await query('SELECT * FROM listings WHERE id = $1 AND deleted_at IS NULL', [id]);
  const listing = rows[0];
  if (!listing) throw notFound('Зар олдсонгүй');
  if (listing.user_id !== userId) throw forbidden('Энэ зар таных биш байна');
  return listing;
}

/** Upload-ийн publicId-ууд хэрэглэгчийнх, ашиглагдаагүй эсэхийг шалгаад url-тай нь буцаана */
async function resolveNewUploads(client, publicIds, userId) {
  if (!publicIds.length) return new Map();
  const { rows } = await client.query(
    'SELECT public_id, url FROM uploads WHERE public_id = ANY($1) AND user_id = $2 AND used = false',
    [publicIds, userId]
  );
  if (rows.length !== new Set(publicIds).size) throw badRequest('Зургийн мэдээлэл буруу байна. Дахин upload хийнэ үү.');
  await client.query('UPDATE uploads SET used = true WHERE public_id = ANY($1)', [publicIds]);
  return new Map(rows.map((r) => [r.public_id, r.url]));
}

/** Зарын төлбөрийг тооцно: багц → анхны үнэгүй зар → энгийн үнэ */
async function computePricing(client, userId, data, settings) {
  const isAdopt = data.type === 'pet' && data.category === 'adopt';
  const pkg = isAdopt ? null : await findSubscriptionFor(client, userId, data.type, data.category);
  if (pkg && !pkg.full) {
    const pricing = priceFor(data, settings, { packageLabel: `${pkg.plan.label} (${pkg.used + 1}/${pkg.plan.quota})` });
    return { pricing, subscriptionId: pkg.sub.id };
  }
  const firstFree = !isAdopt && (await isFirstFreeEligible(client, userId, settings));
  const quotaFullLabel = pkg?.full ? `багцын хязгаар (${pkg.used}/${pkg.plan.quota}) дүүрсэн` : null;
  return { pricing: priceFor(data, settings, { firstFree, quotaFullLabel }), subscriptionId: null };
}

// ---------- Нийтийн ----------

router.get(
  '/',
  ah(async (req, res) => {
    const q = req.query;
    const { page, limit, offset } = pageParams(q);
    const type = LISTING_TYPES.includes(q.type) ? q.type : 'pet';
    const where = [ALIVE, `l.status = 'active'`, `l.expires_at > now()`, `l.type = $1`];
    const params = [type];
    const add = (sql, value) => {
      params.push(value);
      where.push(sql.replaceAll('?', `$${params.length}`));
    };

    if (q.category && CATEGORIES[type].includes(q.category)) add('l.category = ?', q.category);
    if (q.animal && ANIMALS.includes(q.animal)) add('l.animal = ?', q.animal);
    if (q.district && DISTRICTS.includes(q.district)) add('l.district = ?', q.district);
    if (q.vaccinated === '1') where.push('l.vaccinated = true');
    if (q.documents === '1') where.push('l.has_documents = true');
    if (q.delivery === '1') where.push(`(l.attrs->>'delivery')::boolean IS TRUE`);
    if (q.minPrice && !Number.isNaN(Number(q.minPrice))) add('l.price >= ?', Number(q.minPrice));
    if (q.maxPrice && !Number.isNaN(Number(q.maxPrice))) add('l.price <= ?', Number(q.maxPrice));
    if (typeof q.q === 'string' && q.q.trim()) add('(l.title ILIKE ? OR l.breed ILIKE ? OR l.description ILIKE ?)', `%${q.q.trim()}%`);

    const whereSql = where.join(' AND ');
    const listParams = [...params];
    let order;
    if (q.sort === 'price_asc') order = 'l.price ASC NULLS FIRST, l.created_at DESC';
    else if (q.sort === 'price_desc') order = 'l.price DESC NULLS LAST, l.created_at DESC';
    else {
      // Анхдагч: төлбөртэй frame-тэй зарууд эхэнд
      listParams.push(PAID_FRAMES);
      order = `(l.frame = ANY($${listParams.length})) DESC, l.created_at DESC`;
    }

    const [{ rows }, { rows: countRows }] = await Promise.all([
      query(`${LIST_SELECT} WHERE ${whereSql} ORDER BY ${order} LIMIT ${limit} OFFSET ${offset}`, listParams),
      query(`SELECT count(*)::int AS n FROM listings l WHERE ${whereSql}`, params)
    ]);
    const total = countRows[0].n;
    res.json({ items: rows.map((r) => toListing(r)), total, page, pages: Math.max(1, Math.ceil(total / limit)) });
  })
);

router.get(
  '/featured',
  ah(async (req, res) => {
    const limit = Math.min(12, Math.max(1, parseInt(req.query.limit, 10) || 8));
    const { rows } = await query(
      `${LIST_SELECT} WHERE ${ALIVE} AND l.status = 'active' AND l.expires_at > now() AND l.type = 'pet'
       ORDER BY (l.frame = ANY($1)) DESC, l.created_at DESC LIMIT ${limit}`,
      [PAID_FRAMES]
    );
    res.json({ items: rows.map((r) => toListing(r)) });
  })
);

// ---------- Үнийн тооцоо (зар оруулах формын "Төлбөр" алхамд) ----------

router.post(
  '/quote',
  requireUser,
  ah(async (req, res) => {
    const data = quoteSchema.parse(req.body);
    if (data.type !== 'pet') data.frame = 'paw';
    const isAdopt = data.type === 'pet' && data.category === 'adopt';
    const settings = await getSettings();
    const { pricing } = await computePricing({ query }, req.user.id, { ...data, price: isAdopt ? null : data.price ?? null }, settings);
    res.json(pricing);
  })
);

// ---------- Миний зарууд ----------

router.get(
  '/mine',
  requireUser,
  ah(async (req, res) => {
    const { rows } = await query(`${LIST_SELECT} WHERE ${ALIVE} AND l.user_id = $1 ORDER BY l.created_at DESC`, [req.user.id]);
    const { rows: pays } = await query(
      `SELECT * FROM payments WHERE user_id = $1 AND status = 'pending' ORDER BY created_at DESC`,
      [req.user.id]
    );
    const subs = await activeSubscriptions({ query }, req.user.id);
    const pendingByListing = new Map();
    for (const p of pays) if (!pendingByListing.has(p.listing_id)) pendingByListing.set(p.listing_id, toPayment(p));
    res.json({
      items: rows.map((r) => ({ ...toListing(r), pendingPayment: pendingByListing.get(r.id) || null })),
      subscriptions: subs.map(toSubscription)
    });
  })
);

router.get(
  '/:id',
  optionalUser,
  ah(async (req, res) => {
    if (!UUID.test(req.params.id)) throw notFound('Зар олдсонгүй');
    const { rows } = await query(`${LIST_SELECT} WHERE ${ALIVE} AND l.id = $1`, [req.params.id]);
    const row = rows[0];
    if (!row) throw notFound('Зар олдсонгүй');
    const isOwner = req.user?.id === row.user_id;
    const isPublic = row.status === 'active' && new Date(row.expires_at) > new Date();
    if (!isPublic && !isOwner) throw notFound('Зар олдсонгүй эсвэл хугацаа нь дууссан');
    if (isPublic && !isOwner) {
      await query('UPDATE listings SET views = views + 1 WHERE id = $1', [row.id]);
      row.views += 1;
    }
    const images = await imagesFor(row.id);
    res.json({ listing: { ...toListing(row, images), isOwner } });
  })
);

// ---------- Зар үүсгэх ----------

router.post(
  '/',
  requireUser,
  ah(async (req, res) => {
    const data = createSchema.parse(req.body);
    const attrs = parseAttrs(data.type, data.attrs);
    if (data.type !== 'pet') data.frame = 'paw'; // frame зөвхөн амьтны зарт
    const settings = await getSettings();
    const isAdopt = data.type === 'pet' && data.category === 'adopt';
    if (isAdopt) data.price = null; // үрчлүүлэх зарт үнэ байхгүй

    // Бүх шинэ зар (амьтан, бараа, үйлчилгээ) админы шалгалтад орно.
    // Төлбөртэй бол хүлээгдэж буй төлбөр үүснэ — админ батлахад хамт баталгаажна.
    const result = await tx(async (client) => {
      // Нэг хэрэглэгчийн зэрэг хүсэлтийг дараалуулна (анхны үнэгүй зар, багцын хязгаар, үрчлэлтийн хязгаар)
      await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [req.user.id]);

      if (isAdopt) {
        const max = Number(settings.adopt_max_active ?? 3);
        const open = await countOpenAdopts(client, req.user.id);
        if (open >= max) {
          throw badRequest(
            `Нэг хэрэглэгч зэрэг ${max} хүртэл үрчлүүлэх зартай байна. Үрчлэгдсэн амьтны зарыг "Үрчлэгдсэн" гэж тэмдэглэх эсвэл устгана уу.`
          );
        }
      }

      const { pricing, subscriptionId } = await computePricing(client, req.user.id, data, settings);

      const urlMap = await resolveNewUploads(client, data.images, req.user.id);
      const { rows } = await client.query(
        `INSERT INTO listings (user_id, type, category, animal, title, description, breed, age_months, gender,
           vaccinated, has_documents, price, district, contact_phone, frame, status, expires_at, attrs, first_free, subscription_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'pending_review',NULL,$16::jsonb,$17,$18) RETURNING *`,
        [
          req.user.id,
          data.type,
          data.category,
          data.type === 'pet' ? data.animal : null,
          data.title,
          data.description,
          data.type === 'pet' ? data.breed ?? null : null,
          data.type === 'pet' ? data.ageMonths ?? null : null,
          data.type === 'pet' ? data.gender ?? null : null,
          data.type === 'pet' && data.vaccinated,
          data.type === 'pet' && data.hasDocuments,
          isAdopt ? null : data.price ?? null,
          data.district,
          data.contactPhone,
          data.frame,
          JSON.stringify(attrs),
          pricing.firstFree,
          subscriptionId
        ]
      );
      const listing = rows[0];
      for (const [i, pid] of data.images.entries()) {
        await client.query('INSERT INTO listing_images (listing_id, url, public_id, sort) VALUES ($1,$2,$3,$4)', [
          listing.id,
          urlMap.get(pid),
          pid,
          i
        ]);
      }
      let payment = null;
      if (pricing.amount > 0) {
        const { rows: p } = await client.query(
          `INSERT INTO payments (user_id, listing_id, kind, amount, breakdown, reference_code)
           VALUES ($1,$2,'new',$3,$4::jsonb,$5) RETURNING *`,
          [req.user.id, listing.id, pricing.amount, JSON.stringify(pricing.breakdown), referenceCode()]
        );
        payment = p[0];
      }
      return { listing, payment, pricing };
    });

    notifyNewListing(result.listing, req.user, result.payment);
    const images = await imagesFor(result.listing.id);
    res.status(201).json({
      listing: toListing(result.listing, images),
      payment: toPayment(result.payment),
      bank: result.payment ? settings.bank_info : null,
      firstFree: result.pricing.firstFree,
      covered: result.pricing.covered
    });
  })
);

// ---------- Засах ----------
// Идэвхтэй зарыг засвал → дахин шалгалтад (төлбөргүй, үлдсэн хугацаа хадгалагдана)
// Татгалзсан зарыг засвал → дахин илгээгдэнэ (өмнө нь төлөөгүй бол шинэ төлбөр; анхны үнэгүй зар, багцын зар бол суурь үнэ 0 хэвээр)

router.patch(
  '/:id',
  requireUser,
  ah(async (req, res) => {
    const listing = await getOwnedListing(req.params.id, req.user.id);
    if (listing.status === 'sold') throw badRequest('Зарагдсан зарыг засах боломжгүй');
    if (listing.status === 'rejected' && listing.reject_reason === 'Бүртгэл хаагдсан') throw forbidden('Таны бүртгэл хаагдсан байна');
    const data = updateSchema.parse(req.body);
    const isAdopt = listing.type === 'pet' && listing.category === 'adopt';
    const isPet = listing.type === 'pet';

    const map = {
      animal: 'animal',
      title: 'title',
      description: 'description',
      breed: 'breed',
      ageMonths: 'age_months',
      gender: 'gender',
      vaccinated: 'vaccinated',
      hasDocuments: 'has_documents',
      price: 'price',
      district: 'district',
      contactPhone: 'contact_phone'
    };
    const petOnly = new Set(['animal', 'breed', 'ageMonths', 'gender', 'vaccinated', 'hasDocuments']);

    let newPayment = null;
    const removed = await tx(async (client) => {
      const sets = [];
      const params = [];
      for (const [key, col] of Object.entries(map)) {
        if (data[key] === undefined) continue;
        if (key === 'price' && isAdopt) continue;
        if (petOnly.has(key) && !isPet) continue;
        params.push(data[key]);
        sets.push(`${col} = $${params.length}`);
      }
      if (data.attrs !== undefined && !isPet) {
        const merged = parseAttrs(listing.type, { ...(listing.attrs || {}), ...data.attrs });
        params.push(JSON.stringify(merged));
        sets.push(`attrs = $${params.length}::jsonb`);
      }

      const changed = sets.length > 0 || Boolean(data.images);
      if (changed && (listing.status === 'active' || listing.status === 'rejected')) {
        sets.push(`status = 'pending_review'`, `reject_reason = NULL`);
      }
      if (sets.length) {
        params.push(listing.id);
        await client.query(`UPDATE listings SET ${sets.join(', ')}, updated_at = now() WHERE id = $${params.length}`, params);
      }

      // Татгалзсан зарыг дахин илгээх: баталгаажсан/хүлээгдэж буй "new" төлбөр байхгүй бол шинээр төлбөр үүсгэнэ
      if (changed && listing.status === 'rejected') {
        const { rows: paid } = await client.query(
          `SELECT 1 FROM payments WHERE listing_id = $1 AND kind = 'new' AND status IN ('confirmed', 'pending')`,
          [listing.id]
        );
        if (!paid.length) {
          const settings = await getSettings();
          const current = { ...listing, price: data.price !== undefined && !isAdopt ? data.price : listing.price };
          const { amount, breakdown } = priceFor(current, settings, {
            firstFree: listing.first_free === true,
            packageLabel: listing.subscription_id ? 'багцаар' : null
          });
          if (amount > 0) {
            const { rows: p } = await client.query(
              `INSERT INTO payments (user_id, listing_id, kind, amount, breakdown, reference_code)
               VALUES ($1,$2,'new',$3,$4::jsonb,$5) RETURNING *`,
              [req.user.id, listing.id, amount, JSON.stringify(breakdown), referenceCode()]
            );
            newPayment = p[0];
          }
        }
      }

      if (!data.images) return [];
      if (isPet && data.images.length < 1) throw badRequest('Дор хаяж 1 зураг үлдээнэ үү');
      const old = await imagesFor(listing.id, client);
      const oldMap = new Map(old.map((i) => [i.public_id, i.url]));
      const fresh = data.images.filter((pid) => !oldMap.has(pid));
      const freshMap = await resolveNewUploads(client, fresh, req.user.id);
      await client.query('DELETE FROM listing_images WHERE listing_id = $1', [listing.id]);
      for (const [i, pid] of data.images.entries()) {
        await client.query('INSERT INTO listing_images (listing_id, url, public_id, sort) VALUES ($1,$2,$3,$4)', [
          listing.id,
          oldMap.get(pid) || freshMap.get(pid),
          pid,
          i
        ]);
      }
      return old.filter((i) => !data.images.includes(i.public_id)).map((i) => i.public_id);
    });

    // Засварт хассан зургийг л устгана (зар өөрөө soft delete биш)
    await destroyImages(removed);
    const { rows } = await query(`${LIST_SELECT} WHERE l.id = $1`, [listing.id]);
    if (listing.status === 'active' && rows[0].status === 'pending_review') notifyEditedListing(rows[0], req.user);
    if (listing.status === 'rejected' && rows[0].status === 'pending_review') notifyNewListing(rows[0], req.user, newPayment);
    const settings = newPayment ? await getSettings() : null;
    res.json({
      listing: toListing(rows[0], await imagesFor(listing.id)),
      payment: toPayment(newPayment),
      bank: settings ? settings.bank_info : null
    });
  })
);

// Зарагдсан / үрчлэгдсэн гэж тэмдэглэх (багцын хязгаараас чөлөөлөгдөнө)
router.post(
  '/:id/sold',
  requireUser,
  ah(async (req, res) => {
    const listing = await getOwnedListing(req.params.id, req.user.id);
    if (listing.status !== 'active') throw badRequest('Зөвхөн идэвхтэй зарыг зарагдсан гэж тэмдэглэнэ');
    await query(`UPDATE listings SET status = 'sold', updated_at = now() WHERE id = $1`, [listing.id]);
    res.json({ ok: true });
  })
);

// Сунгах — багцын зар бол багцын хугацаа хүртэл үнэгүй; бусад нь шинэ төлбөр (үнэгүй бол шууд сунгана)
router.post(
  '/:id/renew',
  requireUser,
  ah(async (req, res) => {
    const listing = await getOwnedListing(req.params.id, req.user.id);
    if (!['active', 'expired'].includes(listing.status)) throw badRequest('Энэ зарыг сунгах боломжгүй');

    const { rows: pending } = await query(
      `SELECT * FROM payments WHERE listing_id = $1 AND status = 'pending' ORDER BY created_at DESC LIMIT 1`,
      [listing.id]
    );
    const settings = await getSettings();
    if (pending[0]) return res.json({ payment: toPayment(pending[0]), bank: settings.bank_info });

    if (listing.subscription_id) {
      const { rows: s } = await query(
        'SELECT expires_at FROM subscriptions WHERE id = $1 AND cancelled_at IS NULL AND expires_at > now()',
        [listing.subscription_id]
      );
      if (s[0]) {
        await query(`UPDATE listings SET status = 'active', expires_at = $1, updated_at = now() WHERE id = $2`, [
          s[0].expires_at,
          listing.id
        ]);
        return res.json({ payment: null, renewed: true });
      }
      // Багц дууссан → энгийн зар болж, энгийн үнээр сунгана
      await query('UPDATE listings SET subscription_id = NULL WHERE id = $1', [listing.id]);
    }

    const { amount, breakdown } = priceFor(listing, settings);
    const days = Number(settings.listing_days) || 30;
    if (amount === 0) {
      await query(
        `UPDATE listings SET status = 'active', expires_at = GREATEST(COALESCE(expires_at, now()), now()) + make_interval(days => $1::int),
         updated_at = now() WHERE id = $2`,
        [String(days), listing.id]
      );
      return res.json({ payment: null, renewed: true });
    }
    const { rows } = await query(
      `INSERT INTO payments (user_id, listing_id, kind, amount, breakdown, reference_code)
       VALUES ($1,$2,'renew',$3,$4::jsonb,$5) RETURNING *`,
      [req.user.id, listing.id, amount, JSON.stringify(breakdown), referenceCode()]
    );
    notifyRenewal(listing, req.user, rows[0]);
    res.status(201).json({ payment: toPayment(rows[0]), bank: settings.bank_info });
  })
);

// Soft delete — зар, зураг, төлбөрийн түүх хадгалагдана. Админ сэргээж чадна.
router.delete(
  '/:id',
  requireUser,
  ah(async (req, res) => {
    const listing = await getOwnedListing(req.params.id, req.user.id);
    await tx(async (client) => {
      await client.query(`UPDATE listings SET deleted_at = now(), deleted_by = 'user', updated_at = now() WHERE id = $1`, [listing.id]);
      await client.query(
        `UPDATE payments SET status = 'rejected', note = 'Хэрэглэгч зараа устгасан', confirmed_at = now()
         WHERE listing_id = $1 AND status = 'pending'`,
        [listing.id]
      );
    });
    res.json({ ok: true });
  })
);

export default router;