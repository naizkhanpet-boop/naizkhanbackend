import { ZodError } from 'zod';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const badRequest = (msg) => new HttpError(400, msg);
export const notFound = (msg = 'Олдсонгүй') => new HttpError(404, msg);
export const forbidden = (msg = 'Хандах эрхгүй') => new HttpError(403, msg);

/** async route-ийн алдааг error middleware руу дамжуулна */
export const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/** zod schema-аар шалгаад parse хийсэн утгыг буцаана */
export function parse(schema, data) {
  return schema.parse(data);
}

export function errorHandler(err, req, res, _next) {
  if (err instanceof ZodError) {
    const first = err.issues[0];
    const field = first?.path?.join('.') || '';
    return res.status(400).json({ error: first?.message || 'Мэдээлэл буруу байна', field });
  }
  if (err?.code === 'LIMIT_FILE_SIZE') {
    return res.status(400).json({ error: 'Зургийн хэмжээ 8MB-аас ихгүй байх ёстой' });
  }
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? 'Серверийн алдаа гарлаа' : err.message });
}

export function pageParams(q, defLimit = 12, maxLimit = 48) {
  const page = Math.max(1, parseInt(q.page, 10) || 1);
  const limit = Math.min(maxLimit, Math.max(1, parseInt(q.limit, 10) || defLimit));
  return { page, limit, offset: (page - 1) * limit };
}

export function referenceCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 6; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return `NZ-${s}`;
}
