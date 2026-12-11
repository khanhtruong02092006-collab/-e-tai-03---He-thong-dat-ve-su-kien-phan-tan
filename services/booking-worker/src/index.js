import amqp from 'amqplib';
import pg from 'pg';

const DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://ticket_user:ticket_pass@localhost:5432/ticket_db';
const RABBITMQ_URL = process.env.RABBITMQ_URL || 'amqp://guest:guest@localhost:5672';
const QUEUE = process.env.RABBITMQ_QUEUE || 'booking_queue';
const WORKER_DELAY_MS = Number(process.env.WORKER_DELAY_MS ?? 800);

const pool = new pg.Pool({ connectionString: DATABASE_URL });
pool.on('error', (err) => console.error('[worker] PostgreSQL pool error:', err.message));

async function processBooking(bookingId) {
  if (WORKER_DELAY_MS > 0) {
    await new Promise((r) => setTimeout(r, WORKER_DELAY_MS));
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const bookingRes = await client.query(
      'SELECT * FROM bookings WHERE id = $1 FOR UPDATE',
      [bookingId]
    );
    if (bookingRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return;
    }

    const booking = bookingRes.rows[0];
    if (booking.status !== 'Pending') {
      await client.query('COMMIT');
      return;
    }

    // Khóa dòng sự kiện để chống bán vượt quá số vé khi nhiều yêu cầu chạy đồng thời
    const eventRes = await client.query(
      'SELECT id, available_tickets FROM events WHERE id = $1 FOR UPDATE',
      [booking.event_id]
    );

    if (eventRes.rows.length === 0) {
      await client.query(
        `UPDATE bookings
         SET status = 'Rejected', failure_reason = 'Sự kiện không tồn tại.', processed_at = NOW()
         WHERE id = $1`,
        [booking.id]
      );
      await client.query('COMMIT');
      return;
    }

    const event = eventRes.rows[0];

    if (event.available_tickets >= booking.quantity) {
      await client.query(
        'UPDATE events SET available_tickets = available_tickets - $1 WHERE id = $2',
        [booking.quantity, event.id]
      );
      await client.query(
        `UPDATE bookings
         SET status = 'Confirmed', failure_reason = NULL, processed_at = NOW()
         WHERE id = $1`,
        [booking.id]
      );
      console.log(`[worker] Confirmed booking ${booking.id} (-${booking.quantity} tickets)`);
    } else {
      const reason = `Không đủ vé (yêu cầu ${booking.quantity}, còn ${event.available_tickets}).`;
      await client.query(
        `UPDATE bookings
         SET status = 'Rejected', failure_reason = $2, processed_at = NOW()
         WHERE id = $1`,
        [booking.id, reason]
      );
      console.log(`[worker] Rejected booking ${booking.id}: ${reason}`);
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function start() {
  for (let i = 1; i <= 15; i++) {
    try {
      await pool.query('SELECT 1');
      console.log('[worker] Connected to PostgreSQL');
      break;
    } catch (err) {
      if (i === 15) throw err;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }

  for (let i = 1; i <= 15; i++) {
    try {
      const conn = await amqp.connect(RABBITMQ_URL);
      conn.on('error', (err) => console.error('[worker] RabbitMQ error:', err.message));
      conn.on('close', () => process.exit(1));
      const channel = await conn.createChannel();
      await channel.assertQueue(QUEUE, { durable: true });
      await channel.prefetch(1);

      console.log(`[worker] Waiting for messages in "${QUEUE}"...`);

      await channel.consume(QUEUE, async (msg) => {
        if (!msg) return;
        try {
          const { bookingId } = JSON.parse(msg.content.toString());
          await processBooking(bookingId);
          channel.ack(msg);
        } catch (err) {
          console.error('[worker] Error processing message:', err.message);
          channel.nack(msg, false, false);
        }
      });
      return;
    } catch (err) {
      if (i === 15) throw err;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

start().catch((err) => {
  console.error('[worker] Startup failed:', err);
  process.exit(1);
});
