import { config } from './config.js';
import { createApp } from './app.js';
import { migrate } from './migrate.js';
import { startCron, expireListings } from './jobs/cron.js';

async function main() {
  // Сервер асах бүрт schema-г шалгана (IF NOT EXISTS тул аюулгүй)
  await migrate({ silent: true });
  await expireListings();
  startCron();

  const app = createApp();
  app.listen(config.port, () => {
    console.log(`🐾 Naizkhan API: http://localhost:${config.port}`);
    if (config.otpDevMode) console.log('📱 OTP_DEV_MODE идэвхтэй — SMS илгээхгүй, код console-д гарна');
  });
}

main().catch((err) => {
  console.error('❌ Сервер асахад алдаа:', err);
  process.exit(1);
});
