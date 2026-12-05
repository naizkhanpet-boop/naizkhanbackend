import { Router } from 'express';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { query } from '../db.js';
import { config } from '../config.js';
import { ah, badRequest, HttpError } from '../lib/http.js';
import { PHONE_REGEX } from '../lib/constants.js';
import { sendOtpSms } from '../lib/sms.js';
import { requireUser, requireAdmin, signUserToken, signAdminToken } from '../middleware/auth.js';

const router = Router();

const otpLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 10, standardHeaders: true, legacyHeaders: false });
const loginLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 20, standardHeaders: true, legacyHeaders: false });

const phoneSchema = z.string().trim().regex(PHONE_REGEX, 'Утасны дугаар 8 оронтой байх ёстой');
const nameSchema = z.string().trim().min(2, 'Нэрээ оруулна уу').max(60, 'Нэр хэт урт байна');

const OTP_TTL_MS = 5 * 60_000;
const OTP_RESEND_MS = 60_000;
const OTP_MAX_ATTEMPTS = 5;

// 1-р алхам: утас (+ нэр) → SMS код
router.post(
  '/request-otp',
  otpLimiter,
  ah(async (req, res) => {
    const phone = phoneSchema.parse(req.body.phone);

    const { rows: existing } = await query('SELECT created_at FROM otp_codes WHERE phone = $1', [phone]);
    if (existing[0] && Date.now() - new Date(existing[0].created_at).getTime() < OTP_RESEND_MS) {
      throw new HttpError(429, 'Код дөнгөж илгээсэн. 1 минутын дараа дахин оролдоно уу.');
    }

    const code = String(crypto.randomInt(100000, 1000000));
    const codeHash = await bcrypt.hash(code, 8);
    await query(
      `INSERT INTO otp_codes (phone, code_hash, expires_at, attempts, created_at)
       VALUES ($1, $2, $3, 0, now())
       ON CONFLICT (phone) DO UPDATE SET code_hash = EXCLUDED.code_hash, expires_at = EXCLUDED.expires_at,
         attempts = 0, created_at = now()`,
      [phone, codeHash, new Date(Date.now() + OTP_TTL_MS)]
    );

    await sendOtpSms(phone, code);

    const { rows: users } = await query('SELECT 1 FROM users WHERE phone = $1', [phone]);
    res.json({
      ok: true,
      isNewUser: users.length === 0,
      ...(config.otpDevMode ? { devCode: code } : {})
    });
  })
);

// 2-р алхам: код шалгаад нэвтрүүлнэ. Шинэ хэрэглэгч бол нэр заавал.
router.post(
  '/verify-otp',
  loginLimiter,
  ah(async (req, res) => {
    const body = z
      .object({ phone: phoneSchema, code: z.string().trim().regex(/^\d{6}$/, '6 оронтой код оруулна уу'), name: z.string().optional() })
      .parse(req.body);

    const { rows } = await query('SELECT * FROM otp_codes WHERE phone = $1', [body.phone]);
    const otp = rows[0];
    if (!otp || new Date(otp.expires_at).getTime() < Date.now()) {
      throw badRequest('Кодын хугацаа дууссан. Шинэ код авна уу.');
    }
    if (otp.attempts >= OTP_MAX_ATTEMPTS) {
      throw new HttpError(429, 'Хэт олон удаа буруу оруулсан. Шинэ код авна уу.');
    }
    const ok = await bcrypt.compare(body.code, otp.code_hash);
    if (!ok) {
      await query('UPDATE otp_codes SET attempts = attempts + 1 WHERE phone = $1', [body.phone]);
      throw badRequest('Код буруу байна');
    }

    let { rows: users } = await query('SELECT * FROM users WHERE phone = $1', [body.phone]);
    let user = users[0];
    if (!user) {
      const name = nameSchema.parse(body.name);
      ({ rows: users } = await query('INSERT INTO users (name, phone, last_login_at) VALUES ($1, $2, now()) RETURNING *', [
        name,
        body.phone
      ]));
      user = users[0];
    } else {
      if (user.is_blocked) throw new HttpError(403, 'Таны бүртгэл хаагдсан байна');
      await query('UPDATE users SET last_login_at = now() WHERE id = $1', [user.id]);
    }
    await query('DELETE FROM otp_codes WHERE phone = $1', [body.phone]);

    res.json({ token: signUserToken(user.id), user: { id: user.id, name: user.name, phone: user.phone } });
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

export default router;
