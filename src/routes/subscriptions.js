import { Router } from 'express';
import { z } from 'zod';
import { query, tx } from '../db.js';
import { ah, badRequest, referenceCode } from '../lib/http.js';
import { getSettings } from '../lib/settings.js';
import { PLANS, PLAN_IDS, PLAN_MONTHS, activeSubscriptions, planAmount, planList } from '../lib/plans.js';
import { toPayment, toSubscription } from '../lib/mappers.js';
import { notifySubscriptionRequest } from '../lib/notify.js';
import { requireUser } from '../middleware/auth.js';

const router = Router();

// Нийтийн: багцуудын үнэ
router.get(
  '/plans',
  ah(async (_req, res) => res.json({ plans: planList() }))
);

// Миний идэвхтэй багцууд + хүлээгдэж буй захиалга
router.get(
  '/mine',
  requireUser,
  ah(async (req, res) => {
    const [subs, { rows }] = await Promise.all([
      activeSubscriptions({ query }, req.user.id),
      query(
        `SELECT * FROM payments WHERE user_id = $1 AND kind = 'subscription' AND status = 'pending'
         ORDER BY created_at DESC LIMIT 1`,
        [req.user.id]
      )
    ]);
    const settings = rows[0] ? await getSettings() : null;
    res.json({
      subscriptions: subs.map(toSubscription),
      pending: toPayment(rows[0]) || null,
      bank: settings ? settings.bank_info : null
    });
  })
);

// Багц захиалах → хүлээгдэж буй төлбөр үүснэ. Гүйлгээний утга = хэрэглэгчийн утасны дугаар.
router.post(
  '/',
  requireUser,
  ah(async (req, res) => {
    const body = z
      .object({
        plan: z.enum(PLAN_IDS),
        months: z
          .number()
          .int()
          .refine((m) => PLAN_MONTHS.includes(m), 'Хугацаа буруу байна')
      })
      .parse(req.body);
    const plan = PLANS[body.plan];
    const amount = planAmount(body.plan, body.months);

    const payment = await tx(async (client) => {
      await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [req.user.id]);
      const { rows: pending } = await client.query(
        `SELECT 1 FROM payments WHERE user_id = $1 AND kind = 'subscription' AND status = 'pending'`,
        [req.user.id]
      );
      if (pending.length) {
        throw badRequest('Таны өмнөх багцын захиалга төлбөр хүлээж байна. Төлөх эсвэл цуцлаад дахин сонгоно уу.');
      }
      const { rows } = await client.query(
        `INSERT INTO payments (user_id, listing_id, kind, amount, breakdown, reference_code, plan, months)
         VALUES ($1, NULL, 'subscription', $2, $3::jsonb, $4, $5, $6) RETURNING *`,
        [
          req.user.id,
          amount,
          JSON.stringify([{ label: `Багц: ${plan.label} · ${body.months} сар`, amount }]),
          referenceCode(),
          body.plan,
          body.months
        ]
      );
      return rows[0];
    });

    notifySubscriptionRequest(plan.label, body.months, req.user, payment);
    const settings = await getSettings();
    res.status(201).json({ payment: toPayment(payment), bank: settings.bank_info });
  })
);

// Хүлээгдэж буй захиалгаа цуцлах
router.delete(
  '/request',
  requireUser,
  ah(async (req, res) => {
    const { rowCount } = await query(
      `UPDATE payments SET status = 'rejected', note = 'Хэрэглэгч цуцалсан', confirmed_at = now()
       WHERE user_id = $1 AND kind = 'subscription' AND status = 'pending'`,
      [req.user.id]
    );
    if (!rowCount) throw badRequest('Цуцлах захиалга алга');
    res.json({ ok: true });
  })
);

export default router;