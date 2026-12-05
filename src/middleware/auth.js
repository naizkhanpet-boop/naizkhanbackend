import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { query } from '../db.js';

function bearer(req) {
  const h = req.headers.authorization || '';
  return h.startsWith('Bearer ') ? h.slice(7) : null;
}

export function signUserToken(userId) {
  return jwt.sign({ sub: userId, typ: 'user' }, config.jwtSecret, { expiresIn: '60d' });
}

export function signAdminToken(adminId) {
  return jwt.sign({ sub: adminId, typ: 'admin' }, config.adminJwtSecret, { expiresIn: '12h' });
}

async function loadUser(token) {
  const payload = jwt.verify(token, config.jwtSecret);
  if (payload.typ !== 'user') return null;
  const { rows } = await query('SELECT id, name, phone, is_blocked, created_at FROM users WHERE id = $1', [payload.sub]);
  return rows[0] || null;
}

export async function requireUser(req, res, next) {
  try {
    const token = bearer(req);
    if (!token) return res.status(401).json({ error: 'Нэвтэрнэ үү' });
    const user = await loadUser(token);
    if (!user) return res.status(401).json({ error: 'Нэвтрэх хугацаа дууссан. Дахин нэвтэрнэ үү.' });
    if (user.is_blocked) return res.status(403).json({ error: 'Таны бүртгэл хаагдсан байна' });
    req.user = user;
    next();
  } catch {
    res.status(401).json({ error: 'Нэвтрэх хугацаа дууссан. Дахин нэвтэрнэ үү.' });
  }
}

/** Token байвал req.user-г тавина, байхгүй бол зүгээр үргэлжилнэ */
export async function optionalUser(req, _res, next) {
  try {
    const token = bearer(req);
    if (token) {
      const user = await loadUser(token);
      if (user && !user.is_blocked) req.user = user;
    }
  } catch {
    /* token буруу бол нэвтрээгүй гэж үзнэ */
  }
  next();
}

export async function requireAdmin(req, res, next) {
  try {
    const token = bearer(req);
    if (!token) return res.status(401).json({ error: 'Нэвтэрнэ үү' });
    const payload = jwt.verify(token, config.adminJwtSecret);
    if (payload.typ !== 'admin') return res.status(401).json({ error: 'Хандах эрхгүй' });
    const { rows } = await query('SELECT id, email, name FROM admins WHERE id = $1', [payload.sub]);
    if (!rows[0]) return res.status(401).json({ error: 'Хандах эрхгүй' });
    req.admin = rows[0];
    next();
  } catch {
    res.status(401).json({ error: 'Нэвтрэх хугацаа дууссан' });
  }
}
