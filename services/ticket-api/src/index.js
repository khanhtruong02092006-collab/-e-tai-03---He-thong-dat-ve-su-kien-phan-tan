import express from 'express';
import cors from 'cors';
import { v4 as uuidv4, validate as isUuid } from 'uuid';
import { pool, waitForDb } from './db.js';
import { connectRabbitMQ, publishBooking } from './rabbitmq.js';

const app = express();
const PORT = Number(process.env.PORT || 3000);

app.use(cors());
app.use(express.json());

// 1. GET /events - Danh sách sự kiện và số vé còn lại
app.get('/events', async (_req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT * FROM events ORDER BY event_date ASC, id ASC'
    );
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Lỗi khi lấy danh sách sự kiện.' });
  }
});

// 2. GET /events/:id - Chi tiết một sự kiện
app.get('/events/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'ID sự kiện không hợp lệ.' });
  }

  try {
    const { rows } = await pool.query('SELECT * FROM events WHERE id = $1', [id]);
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Không tìm thấy sự kiện.' });
    }
    res.json(rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Lỗi khi lấy thông tin sự kiện.' });
  }
});

// 3. POST /bookings - Tạo yêu cầu đặt vé (Pending) và đẩy vào RabbitMQ
app.post('/bookings', async (req, res) => {
  const eventId = Number(req.body?.eventId);
  const userId = String(req.body?.userId || '').trim();
  const quantity = Number(req.body?.quantity);

  if (!Number.isInteger(eventId) || eventId <= 0) {
    return res.status(400).json({ error: 'eventId không hợp lệ.' });
  }
  if (!userId) {
    return res.status(400).json({ error: 'userId không được để trống.' });
  }
  if (!Number.isInteger(quantity) || quantity <= 0) {
    return res.status(400).json({ error: 'quantity phải là số nguyên dương.' });
  }

  try {
    const eventRes = await pool.query('SELECT id FROM events WHERE id = $1', [eventId]);
    if (eventRes.rows.length === 0) {
      return res.status(404).json({ error: 'Sự kiện không tồn tại.' });
    }

    // Tự động tạo user nếu chưa có để thuận tiện kiểm thử
    await pool.query(
      `INSERT INTO users (id, name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING`,
      [userId, `Người dùng ${userId}`]
    );

    const bookingId = uuidv4();
    const { rows } = await pool.query(
      `INSERT INTO bookings (id, event_id, user_id, quantity, status)
       VALUES ($1, $2, $3, $4, 'Pending')
       RETURNING *`,
      [bookingId, eventId, userId, quantity]
    );

    await publishBooking({ bookingId, eventId, userId, quantity });

    res.status(202).json(rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Lỗi khi tạo yêu cầu đặt vé.' });
  }
});

// 4. GET /bookings/:id - Tra cứu trạng thái yêu cầu đặt vé
app.get('/bookings/:id', async (req, res) => {
  const { id } = req.params;
  if (!isUuid(id)) {
    return res.status(400).json({ error: 'Mã đặt vé (UUID) không hợp lệ.' });
  }

  try {
    const { rows } = await pool.query(
      `SELECT b.*, e.title AS event_title, e.venue AS event_venue, e.event_date
       FROM bookings b
       JOIN events e ON e.id = b.event_id
       WHERE b.id = $1`,
      [id]
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Không tìm thấy yêu cầu đặt vé.' });
    }
    res.json(rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Lỗi khi tra cứu đặt vé.' });
  }
});

// 5. GET /users/:userId/bookings - Danh sách vé của một người dùng
app.get('/users/:userId/bookings', async (req, res) => {
  const userId = req.params.userId.trim();
  try {
    const { rows } = await pool.query(
      `SELECT b.*, e.title AS event_title, e.venue AS event_venue, e.event_date, e.price
       FROM bookings b
       JOIN events e ON e.id = b.event_id
       WHERE b.user_id = $1
       ORDER BY b.created_at DESC`,
      [userId]
    );
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Lỗi khi lấy danh sách vé của người dùng.' });
  }
});

async function start() {
  await waitForDb();
  await connectRabbitMQ();
  app.listen(PORT, () => {
    console.log(`[ticket-api] Running on http://0.0.0.0:${PORT}`);
  });
}

start().catch((err) => {
  console.error('[ticket-api] Startup failed:', err);
  process.exit(1);
});
