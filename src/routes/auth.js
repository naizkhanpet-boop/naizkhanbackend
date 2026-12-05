import { Router } from 'express';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { query } from '../db.js';
import { ah, HttpError } from '../lib/http.js';
import { PHONE_REGEX } from '../lib/constants.js';
import { requireUser, requireAdmin, signUserToken, signAdminToken } from '../middleware/auth.js';

const router = Router();

const registerLimiter = rateLimit({ windowMs: 60 * 60_000, limit: 10, standardHeaders: true, legacyHeaders: false });
const loginLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 20, standardHeaders: true, legacyHeaders: false });

const MAX_FAILED = 5;
const LOCK_MINUTES = 15;
const BCRYPT_COST = 10;

// Хэт амархан PIN-үүд: 0000–9999 давхар цифр, дараалал
const WEAK_PINS = new Set([
  ...Array.from({ length: 10 }, (_, i) => String(i).repeat(4)),
  '0123', '1234', '2345', '3456', '4567', '5678', '6789',
  '9876', '8765', '7654', '6543', '5432', '4321', '3210',
  '1212', '1122', '6969', '2580', '0852'
]);

const phoneSchema = z.string().trim().regex(PHONE_REGEX, 'Утасны дугаар 8 оронтой байх ёстой');
const nameSchema = z.string().trim().min(2, 'Нэрээ оруулна уу').max(60, 'Нэр хэт урт байна');
const pinFormat = z.string().trim().regex(/^\d{4}$/, 'PIN 4 оронтой тоо байх ёстой');
const newPinSchema = pinFormat.refine((p) => !WEAK_PINS.has(p), 'Хэт амархан PIN байна. Өөр PIN сонгоно уу');

// Байхгүй хэрэглэгч дээр ч bcrypt ажиллуулж, хариуны хугацаагаар дугаар таах боломжийг хаана
const DUMMY_HASH = bcrypt.hashSync('dummy-pin', BCRYPT_COST);
const INVALID_LOGIN = 'Утасны дугаар эсвэл PIN буруу байна';

const publicUser = (u) => ({ id: u.id, name: u.name, phone: u.phone });

function minutesLeft(lockedUntil) {
  return Math.max(1, Math.ceil((new Date(lockedUntil).getTime() - Date.now()) / 60_000));
}

function randomPin() {
  let pin;
  do {
    pin = String(crypto.randomInt(0, 10000)).padStart(4, '0');
  } while (WEAK_PINS.has(pin));
  return pin;
}

// Бүртгүүлэх: нэр + утас + PIN
router.post(
  '/register',
  registerLimiter,
  ah(async (req, res) => {
    const body = z.object({ name: nameSchema, phone: phoneSchema, pin: newPinSchema }).parse(req.body);

    const { rows: existing } = await query('SELECT id, pin_hash FROM users WHERE phone = $1', [body.phone]);
    if (existing[0]) {
      throw new HttpError(
        409,
        existing[0].pin_hash
          ? 'Энэ дугаар бүртгэлтэй байна. "Нэвтрэх" хэсгээр орно уу.'
          : 'Энэ дугаар бүртгэлтэй боловч PIN тохируулаагүй байна. Админд хандаж PIN авна уу.'
      );
    }

    const pinHash = await bcrypt.hash(body.pin, BCRYPT_COST);
    const { rows } = await query(
      `INSERT INTO users (name, phone, pin_hash, last_login_at)
       VALUES ($1, $2, $3, now())
       ON CONFLICT (phone) DO NOTHING
       RETURNING *`,
      [body.name, body.phone, pinHash]
    );
    if (!rows[0]) throw new HttpError(409, 'Энэ дугаар бүртгэлтэй байна. "Нэвтрэх" хэсгээр орно уу.');

    res.status(201).json({ token: signUserToken(rows[0].id), user: publicUser(rows[0]) });
  })
);

// Нэвтрэх: утас + PIN
router.post(
  '/login',
  loginLimiter,
  ah(async (req, res) => {
    const body = z.object({ phone: phoneSchema, pin: pinFormat }).parse(req.body);

    const { rows } = await query('SELECT * FROM users WHERE phone = $1', [body.phone]);
    const user = rows[0];

    if (!user) {
      await bcrypt.compare(body.pin, DUMMY_HASH);
      throw new HttpError(401, INVALID_LOGIN);
    }

    if (user.locked_until && new Date(user.locked_until).getTime() > Date.now()) {
      throw new HttpError(429, `Хэт олон удаа буруу оруулсан. ${minutesLeft(user.locked_until)} минутын дараа дахин оролдоно уу.`);
    }

    if (!user.pin_hash) {
      throw new HttpError(403, 'Таны бүртгэлд PIN тохируулаагүй байна. Админд хандаж PIN авна уу.');
    }

    const ok = await bcrypt.compare(body.pin, user.pin_hash);
    if (!ok) {
      const { rows: upd } = await query(
        `UPDATE users SET
           failed_attempts = CASE WHEN failed_attempts + 1 >= $2::int THEN 0 ELSE failed_attempts + 1 END,
           locked_until    = CASE WHEN failed_attempts + 1 >= $2::int THEN now() + interval '${LOCK_MINUTES} minutes' ELSE locked_until END
         WHERE id = $1
         RETURNING failed_attempts, locked_until`,
        [user.id, MAX_FAILED]
      );
      const state = upd[0];
      if (state.locked_until && new Date(state.locked_until).getTime() > Date.now()) {
        throw new HttpError(429, `Хэт олон удаа буруу оруулсан. ${LOCK_MINUTES} минутын дараа дахин оролдоно уу.`);
      }
      const left = MAX_FAILED - state.failed_attempts;
      throw new HttpError(401, `${INVALID_LOGIN}. ${left} оролдлого үлдлээ.`);
    }

    if (user.is_blocked) throw new HttpError(403, 'Таны бүртгэл хаагдсан байна');

    await query('UPDATE users SET failed_attempts = 0, locked_until = NULL, last_login_at = now() WHERE id = $1', [user.id]);
    res.json({ token: signUserToken(user.id), user: publicUser(user) });
  })
);

router.get(
  '/me',
  requireUser,
  ah(async (req, res) => {
    const { id, name, phone, created_at } = req.user;
    res.json({ user: { id, name, phone, createdAt: created_at } });
  })
);

router.patch(
  '/me',
  requireUser,
  ah(async (req, res) => {
    const name = nameSchema.parse(req.body.name);
    const { rows } = await query('UPDATE users SET name = $1 WHERE id = $2 RETURNING id, name, phone', [name, req.user.id]);
    res.json({ user: rows[0] });
  })
);

// Хэрэглэгч өөрөө PIN солих (админаас түр PIN авсны дараа)
router.patch(
  '/me/pin',
  requireUser,
  loginLimiter,
  ah(async (req, res) => {
    const body = z.object({ currentPin: pinFormat, newPin: newPinSchema }).parse(req.body);
    const { rows } = await query('SELECT pin_hash FROM users WHERE id = $1', [req.user.id]);
    const ok = rows[0]?.pin_hash ? await bcrypt.compare(body.currentPin, rows[0].pin_hash) : false;
    if (!ok) throw new HttpError(401, 'Одоогийн PIN буруу байна');
    const pinHash = await bcrypt.hash(body.newPin, BCRYPT_COST);
    await query('UPDATE users SET pin_hash = $1, failed_attempts = 0, locked_until = NULL WHERE id = $2', [pinHash, req.user.id]);
    res.json({ ok: true });
  })
);

// Super admin нэвтрэх
router.post(
  '/admin/login',
  loginLimiter,
  ah(async (req, res) => {
    const body = z.object({ email: z.string().trim().toLowerCase().email('Имэйл буруу'), password: z.string().min(1) }).parse(req.body);
    const { rows } = await query('SELECT * FROM admins WHERE email = $1', [body.email]);
    const admin = rows[0];
    const ok = admin ? await bcrypt.compare(body.password, admin.password_hash) : false;
    if (!ok) throw new HttpError(401, 'Имэйл эсвэл нууц үг буруу');
    res.json({ token: signAdminToken(admin.id), admin: { id: admin.id, email: admin.email, name: admin.name } });
  })
);

router.get('/admin/me', requireAdmin, (req, res) => res.json({ admin: req.admin }));

// Админ: хэрэглэгчийн PIN-ийг шинэчилж түр PIN буцаана (PIN мартсан үед)
router.post(
  '/admin/users/:id/reset-pin',
  requireAdmin,
  ah(async (req, res) => {
    const id = z.string().uuid('ID буруу').parse(req.params.id);
    const pin = randomPin();
    const pinHash = await bcrypt.hash(pin, BCRYPT_COST);
    const { rows } = await query(
      `UPDATE users SET pin_hash = $1, failed_attempts = 0, locked_until = NULL
       WHERE id = $2 RETURNING id, name, phone`,
      [pinHash, id]
    );
    if (!rows[0]) throw new HttpError(404, 'Хэрэглэгч олдсонгүй');
    res.json({ pin, user: rows[0] });
  })
);

export default router;