import pg from 'pg';

const DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://ticket_user:ticket_pass@localhost:5432/ticket_db';

export const pool = new pg.Pool({ connectionString: DATABASE_URL });
pool.on('error', (err) => console.error('[ticket-api] PostgreSQL pool error:', err.message));

export async function waitForDb(retries = 15) {
  for (let i = 1; i <= retries; i++) {
    try {
      await pool.query('SELECT 1');
      console.log('[ticket-api] Connected to PostgreSQL');
      return;
    } catch (err) {
      console.log(`[ticket-api] Waiting for PostgreSQL (${i}/${retries})...`);
      if (i === retries) throw err;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}
