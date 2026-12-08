import pg from 'pg';
import { config } from './config.js';

const { Pool } = pg;

export function createDb(databaseUrl = config.databaseUrl) {
  const pool = new Pool({
    connectionString: databaseUrl,
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
  });

  pool.on('error', (err) => {
    console.error('[booking-worker][db] Unexpected pool error:', err.message);
  });

  return {
    pool,
    async getClient() {
      return pool.connect();
    },
    async ping() {
      await pool.query('SELECT 1');
      return true;
    },
    async close() {
      await pool.end();
    },
  };
}
