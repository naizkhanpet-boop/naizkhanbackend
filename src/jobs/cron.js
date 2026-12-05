import cron from 'node-cron';
import { query } from '../db.js';
import { destroyImages } from '../lib/cloudinary.js';

/** Хугацаа нь дууссан зарыг "expired" болгоно */
export async function expireListings() {
  const { rowCount } = await query(
    `UPDATE listings SET status = 'expired', updated_at = now() WHERE status = 'active' AND expires_at < now()`
  );
  if (rowCount) console.log(`⏰ ${rowCount} зарын хугацаа дууслаа`);
}

/** 24 цагаас дээш ашиглагдаагүй upload-уудыг Cloudinary-аас устгана */
export async function cleanupUploads() {
  const { rows } = await query(
    `DELETE FROM uploads WHERE used = false AND created_at < now() - interval '24 hours' RETURNING public_id`
  );
  if (rows.length) {
    await destroyImages(rows.map((r) => r.public_id));
    console.log(`🧹 ${rows.length} ашиглагдаагүй зураг устгалаа`);
  }
  await query(`DELETE FROM otp_codes WHERE expires_at < now() - interval '1 hour'`);
}

export function startCron() {
  cron.schedule('*/30 * * * *', () => expireListings().catch((e) => console.error('expireListings:', e.message)));
  cron.schedule('15 3 * * *', () => cleanupUploads().catch((e) => console.error('cleanupUploads:', e.message)), {
    timezone: 'Asia/Ulaanbaatar'
  });
}
