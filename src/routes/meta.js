import { Router } from 'express';
import { query } from '../db.js';
import { ah } from '../lib/http.js';
import { ANIMALS, CATEGORIES, DISTRICTS, FREE_FRAMES, PAID_FRAMES } from '../lib/constants.js';
import { getSettings } from '../lib/settings.js';
import { toPayment } from '../lib/mappers.js';
import { requireUser } from '../middleware/auth.js';

const router = Router();

// Website-д хэрэгтэй тохиргоо: үнэ, frame, ангилал, банкны мэдээлэл
router.get(
  '/meta',
  ah(async (_req, res) => {
    const s = await getSettings();
    res.json({
      prices: {
        listing: Number(s.listing_price),
        product: Number(s.product_price ?? 3000),
        service: Number(s.service_price ?? 15000),
        adopt: Number(s.adopt_price),
        days: Number(s.listing_days),
        frames: s.frame_prices
      },
      bank: s.bank_info,
      frames: { free: FREE_FRAMES, paid: PAID_FRAMES },
      categories: CATEGORIES,
      animals: ANIMALS,
      districts: DISTRICTS
    });
  })
);

router.get(
  '/payments/mine',
  requireUser,
  ah(async (req, res) => {
    const { rows } = await query(
      `SELECT p.*, l.title AS listing_title FROM payments p LEFT JOIN listings l ON l.id = p.listing_id
       WHERE p.user_id = $1 ORDER BY p.created_at DESC LIMIT 50`,
      [req.user.id]
    );
    res.json({ items: rows.map(toPayment) });
  })
);

export default router;
