import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import { pool } from './db.js';
import { config } from './config.js';
import { DEFAULT_SETTINGS } from './lib/settings.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export async function migrate({ silent = false } = {}) {
  const sql = await fs.readFile(path.join(__dirname, '..', 'sql', 'schema.sql'), 'utf8');
  await pool.query(sql);

  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
    await pool.query('INSERT INTO settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO NOTHING', [
      key,
      JSON.stringify(value)
    ]);
  }

  const { email, password } = config.superadmin;
  if (email && password) {
    const hash = await bcrypt.hash(password, 10);
    const { rowCount } = await pool.query(
      'INSERT INTO admins (email, password_hash) VALUES ($1, $2) ON CONFLICT (email) DO NOTHING',
      [email.toLowerCase(), hash]
    );
    if (rowCount && !silent) console.log(`👤 Super admin үүслээ: ${email}`);
  }
  if (!silent) console.log('✅ Migration амжилттай');
}

// `npm run migrate` гэж шууд ажиллуулсан үед
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  migrate()
    .then(() => pool.end())
    .catch((err) => {
      console.error('❌ Migration алдаа:', err);
      process.exit(1);
    });
}
