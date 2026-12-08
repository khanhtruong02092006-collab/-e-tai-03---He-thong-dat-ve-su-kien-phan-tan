import pg from 'pg';
import { config } from './config.js';

const { Pool } = pg;

export function createDb(databaseUrl = config.databaseUrl) {
  const pool = new Pool({
    connectionString: databaseUrl,
    max: 20,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
  });

  pool.on('error', (err) => {
    console.error('[ticket-api][db] Unexpected pool error:', err.message);
  });

  return {
    pool,
    query: (text, params) => pool.query(text, params),
    async ping() {
      await pool.query('SELECT 1');
      return true;
    },
    async close() {
      await pool.end();
    },
  };
}
