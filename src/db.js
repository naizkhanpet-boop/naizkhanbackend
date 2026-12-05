import pg from 'pg';
import { config } from './config.js';

// BIGINT/NUMERIC-г string биш number болгож уншина (count(*) г.м.)
pg.types.setTypeParser(20, (v) => Number(v));
pg.types.setTypeParser(1700, (v) => Number(v));

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  max: 10,
  idleTimeoutMillis: 30_000
});

pool.on('error', (err) => {
  console.error('PostgreSQL pool алдаа:', err.message);
});

export function query(text, params) {
  return pool.query(text, params);
}

/** Transaction: fn(client) дотор client.query ашигла */
export async function tx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
