import { Router } from 'express';
import multer from 'multer';
import rateLimit from 'express-rate-limit';
import { query } from '../db.js';
import { ah, badRequest, HttpError } from '../lib/http.js';
import { cloudinaryReady, uploadBuffer } from '../lib/cloudinary.js';
import { requireUser } from '../middleware/auth.js';

const router = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (/^image\/(jpeg|png|webp|heic|heif)$/.test(file.mimetype)) cb(null, true);
    else cb(badRequest('Зөвхөн JPG, PNG, WEBP зураг оруулна уу'));
  }
});

const uploadLimiter = rateLimit({ windowMs: 60 * 60_000, limit: 60, standardHeaders: true, legacyHeaders: false });

// Нэг зураг upload. Хариу: { url, publicId }. Зар үүсгэхдээ publicId-г явуулна.
router.post(
  '/',
  requireUser,
  uploadLimiter,
  upload.single('image'),
  ah(async (req, res) => {
    if (!req.file) throw badRequest('Зураг сонгоно уу');
    if (!cloudinaryReady()) throw new HttpError(503, 'Зураг хадгалах үйлчилгээ тохируулаагүй байна');
    const { url, publicId } = await uploadBuffer(req.file.buffer, 'listings');
    await query('INSERT INTO uploads (public_id, url, user_id) VALUES ($1, $2, $3)', [publicId, url, req.user.id]);
    res.status(201).json({ url, publicId });
  })
);

export default router;
