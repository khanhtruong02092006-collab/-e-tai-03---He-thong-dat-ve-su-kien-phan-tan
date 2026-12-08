import express from 'express';
import cors from 'cors';
import { v4 as uuidv4, validate as isUuid } from 'uuid';

function parsePositiveInt(value) {
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0) return null;
  return num;
}

export function createApp({ db, mq }) {
  const app = express();

  app.use(cors());
  app.use(express.json());

  // Request logging middleware
  app.use((req, _res, next) => {
    console.log(`[ticket-api] ${req.method} ${req.path}`);
    next();
  });

  // Healthcheck
  app.get('/health', async (_req, res) => {
    try {
      await db.ping();
      const mqConnected = mq.isConnected();
      res.status(mqConnected ? 200 : 503).json({
        status: mqConnected ? 'ok' : 'degraded',
        service: 'ticket-api',
        database: 'connected',
        rabbitmq: mqConnected ? 'connected' : 'disconnected',
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      res.status(503).json({
        status: 'error',
        service: 'ticket-api',
        database: 'disconnected',
        error: err.message,
      });
    }
  });

  // 1. GET /events - Tra cứu danh sách sự kiện và số vé còn lại
  app.get('/events', async (_req, res) => {
    try {
      const { rows } = await db.query(
        `SELECT id, title, description, venue, event_date, total_tickets, available_tickets, price, created_at, updated_at
         FROM events
         ORDER BY event_date ASC, id ASC`
      );
      res.json({
        total: rows.length,
        events: rows,
      });
    } catch (err) {
      console.error('[ticket-api] GET /events error:', err);
      res.status(500).json({ error: 'Không thể lấy danh sách sự kiện.' });
    }
  });

  // 2. GET /events/:id - Tra cứu chi tiết một sự kiện
  app.get('/events/:id', async (req, res) => {
    const eventId = parsePositiveInt(req.params.id);
    if (!eventId) {
      return res.status(400).json({ error: 'eventId phải là số nguyên dương.' });
    }

    try {
      const { rows } = await db.query(
        `SELECT id, title, description, venue, event_date, total_tickets, available_tickets, price, created_at, updated_at
         FROM events
         WHERE id = $1`,
        [eventId]
      );
      if (rows.length === 0) {
        return res.status(404).json({ error: `Không tìm thấy sự kiện với id=${eventId}.` });
      }
      res.json(rows[0]);
    } catch (err) {
      console.error('[ticket-api] GET /events/:id error:', err);
      res.status(500).json({ error: 'Không thể lấy thông tin sự kiện.' });
    }
  });

  // Bonus: POST /events - Tạo sự kiện mới để hỗ trợ kiểm thử & demo
  app.post('/events', async (req, res) => {
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const venue = typeof req.body?.venue === 'string' ? req.body.venue.trim() : '';
    const description =
      typeof req.body?.description === 'string' ? req.body.description.trim() : '';
    const eventDate = req.body?.eventDate || req.body?.event_date || new Date(Date.now() + 7 * 86400000).toISOString();
    const totalTickets = parsePositiveInt(req.body?.totalTickets ?? req.body?.total_tickets);
    const price = Number(req.body?.price ?? 0);

    if (!title || !venue || !totalTickets || !Number.isFinite(price) || price < 0) {
      return res.status(400).json({
        error: 'Thiếu hoặc sai dữ liệu sự kiện (title, venue, totalTickets > 0, price >= 0).',
      });
    }

    try {
      const { rows } = await db.query(
        `INSERT INTO events (title, description, venue, event_date, total_tickets, available_tickets, price)
         VALUES ($1, $2, $3, $4, $5, $5, $6)
         RETURNING id, title, description, venue, event_date, total_tickets, available_tickets, price, created_at, updated_at`,
        [title, description, venue, eventDate, totalTickets, Math.round(price)]
      );
      res.status(201).json(rows[0]);
    } catch (err) {
      console.error('[ticket-api] POST /events error:', err);
      res.status(500).json({ error: 'Không thể tạo sự kiện mới.' });
    }
  });

  // 3. POST /bookings - Gửi yêu cầu đặt vé (tạo Pending + đẩy vào RabbitMQ)
  app.post('/bookings', async (req, res) => {
    const rawEventId = req.body?.eventId ?? req.body?.event_id;
    const rawUserId = req.body?.userId ?? req.body?.user_id;
    const rawQuantity = req.body?.quantity;
    const userName =
      typeof req.body?.userName === 'string' && req.body.userName.trim()
        ? req.body.userName.trim()
        : null;
    const userEmail =
      typeof req.body?.userEmail === 'string' && req.body.userEmail.trim()
        ? req.body.userEmail.trim()
        : null;

    const eventId = parsePositiveInt(rawEventId);
    const userId =
      rawUserId !== undefined && rawUserId !== null ? String(rawUserId).trim() : '';
    const quantity = parsePositiveInt(rawQuantity);

    if (!eventId) {
      return res.status(400).json({ error: 'eventId phải là số nguyên dương.' });
    }
    if (!userId || userId.length > 64) {
      return res.status(400).json({ error: 'userId không hợp lệ (1-64 ký tự).' });
    }
    if (!quantity || quantity > 100) {
      return res.status(400).json({ error: 'quantity phải là số nguyên từ 1 đến 100.' });
    }

    try {
      // Kiểm tra sự kiện tồn tại
      const eventCheck = await db.query(
        'SELECT id, title FROM events WHERE id = $1',
        [eventId]
      );
      if (eventCheck.rows.length === 0) {
        return res.status(404).json({ error: `Không tìm thấy sự kiện với id=${eventId}.` });
      }

      // Đảm bảo user tồn tại trong bảng users (hỗ trợ cả user có sẵn và user test mới)
      await db.query(
        `INSERT INTO users (id, name, email)
         VALUES ($1, $2, $3)
         ON CONFLICT (id) DO NOTHING`,
        [userId, userName || `Khách hàng ${userId}`, userEmail]
      );

      // Tạo yêu cầu đặt vé với trạng thái Pending
      const bookingId = uuidv4();
      const insertResult = await db.query(
        `INSERT INTO bookings (id, event_id, user_id, quantity, status)
         VALUES ($1, $2, $3, $4, 'Pending')
         RETURNING id, event_id, user_id, quantity, status, failure_reason, processed_by, created_at, processed_at, updated_at`,
        [bookingId, eventId, userId, quantity]
      );
      const booking = insertResult.rows[0];

      // Đẩy message xác nhận vé vào RabbitMQ
      try {
        await mq.publishBookingRequest({
          bookingId: booking.id,
          eventId: booking.event_id,
          userId: booking.user_id,
          quantity: booking.quantity,
          createdAt: booking.created_at,
        });
      } catch (mqErr) {
        console.error('[ticket-api] RabbitMQ publish failed:', mqErr.message);
        await db.query(
          `UPDATE bookings
           SET status = 'Rejected',
               failure_reason = 'Hệ thống hàng đợi (RabbitMQ) tạm thời không khả dụng.',
               processed_at = NOW(),
               updated_at = NOW()
           WHERE id = $1`,
          [booking.id]
        );
        return res.status(503).json({
          error: 'Không thể đưa yêu cầu vào hàng đợi xử lý.',
          bookingId: booking.id,
          status: 'Rejected',
        });
      }

      return res.status(202).json({
        message: 'Yêu cầu đặt vé đã được tạo với trạng thái Pending và đưa vào hàng đợi xử lý.',
        booking: {
          ...booking,
          event_title: eventCheck.rows[0].title,
        },
      });
    } catch (err) {
      console.error('[ticket-api] POST /bookings error:', err);
      res.status(500).json({ error: 'Lỗi máy chủ khi tạo yêu cầu đặt vé.' });
    }
  });

  // 4. GET /bookings/:id - Tra cứu trạng thái yêu cầu đặt vé
  app.get('/bookings/:id', async (req, res) => {
    const bookingId = req.params.id;
    if (!isUuid(bookingId)) {
      return res.status(400).json({ error: 'bookingId phải là UUID hợp lệ.' });
    }

    try {
      const { rows } = await db.query(
        `SELECT b.id, b.event_id, e.title AS event_title, e.venue AS event_venue, e.event_date,
                b.user_id, u.name AS user_name, b.quantity, b.status, b.failure_reason,
                b.processed_by, b.created_at, b.processed_at, b.updated_at
         FROM bookings b
         JOIN events e ON e.id = b.event_id
         JOIN users u ON u.id = b.user_id
         WHERE b.id = $1`,
        [bookingId]
      );

      if (rows.length === 0) {
        return res.status(404).json({ error: `Không tìm thấy yêu cầu đặt vé id=${bookingId}.` });
      }
      res.json(rows[0]);
    } catch (err) {
      console.error('[ticket-api] GET /bookings/:id error:', err);
      res.status(500).json({ error: 'Không thể tra cứu trạng thái đặt vé.' });
    }
  });

  // 5. GET /users/:userId/bookings - Tra cứu danh sách vé của một người dùng
  app.get('/users/:userId/bookings', async (req, res) => {
    const userId = String(req.params.userId || '').trim();
    if (!userId || userId.length > 64) {
      return res.status(400).json({ error: 'userId không hợp lệ.' });
    }

    try {
      const { rows } = await db.query(
        `SELECT b.id, b.event_id, e.title AS event_title, e.venue AS event_venue, e.event_date, e.price,
                b.user_id, b.quantity, b.status, b.failure_reason,
                b.processed_by, b.created_at, b.processed_at, b.updated_at
         FROM bookings b
         JOIN events e ON e.id = b.event_id
         WHERE b.user_id = $1
         ORDER BY b.created_at DESC`,
        [userId]
      );

      res.json({
        userId,
        total: rows.length,
        bookings: rows,
      });
    } catch (err) {
      console.error('[ticket-api] GET /users/:userId/bookings error:', err);
      res.status(500).json({ error: 'Không thể lấy danh sách vé của người dùng.' });
    }
  });

  // 404 handler
  app.use((_req, res) => {
    res.status(404).json({ error: 'Endpoint không tồn tại.' });
  });

  return app;
}
