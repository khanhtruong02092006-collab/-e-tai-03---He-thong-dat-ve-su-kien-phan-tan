import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../services/ticket-api/src/app.js';
import { processBookingMessage } from '../services/booking-worker/src/processor.js';

/**
 * In-memory PostgreSQL mock hỗ trợ transaction & row-level mutex
 * để kiểm thử chính xác hành vi của Ticket API và Booking Worker.
 */
function createMockDb() {
  const users = new Map([
    ['user-1', { id: 'user-1', name: 'Nguyễn Văn An', email: 'an@example.com', created_at: new Date().toISOString() }],
  ]);

  const events = new Map([
    [
      1,
      {
        id: 1,
        title: 'Workshop Hệ phân tán',
        description: 'Sự kiện demo',
        venue: 'Hà Nội',
        event_date: '2026-12-20T19:30:00.000Z',
        total_tickets: 5,
        available_tickets: 5,
        price: 100000,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    ],
  ]);

  const bookings = new Map();
  let nextEventId = 2;

  // Mutex đơn giản giả lập row lock trong transaction khi test concurrency
  let txChain = Promise.resolve();
  function acquireLock() {
    let release;
    const prev = txChain;
    txChain = new Promise((res) => {
      release = res;
    });
    return prev.then(() => release);
  }

  async function runQuery(sql, params = []) {
    const q = sql.replace(/\s+/g, ' ').trim();

    if (q === 'SELECT 1') return { rows: [{ '?column?': 1 }] };

    if (q.startsWith('SELECT id, title, description, venue, event_date, total_tickets, available_tickets, price')) {
      if (q.includes('WHERE id = $1')) {
        const ev = events.get(Number(params[0]));
        return { rows: ev ? [{ ...ev }] : [] };
      }
      return { rows: Array.from(events.values()).map((e) => ({ ...e })) };
    }

    if (q.startsWith('SELECT id, title FROM events WHERE id = $1')) {
      const ev = events.get(Number(params[0]));
      return { rows: ev ? [{ id: ev.id, title: ev.title }] : [] };
    }

    if (q.startsWith('INSERT INTO events')) {
      const id = nextEventId++;
      const ev = {
        id,
        title: params[0],
        description: params[1],
        venue: params[2],
        event_date: params[3],
        total_tickets: params[4],
        available_tickets: params[4],
        price: params[5],
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      events.set(id, ev);
      return { rows: [{ ...ev }] };
    }

    if (q.startsWith('INSERT INTO users')) {
      if (!users.has(params[0])) {
        users.set(params[0], {
          id: params[0],
          name: params[1],
          email: params[2],
          created_at: new Date().toISOString(),
        });
      }
      return { rows: [] };
    }

    if (q.startsWith('INSERT INTO bookings')) {
      const now = new Date().toISOString();
      const b = {
        id: params[0],
        event_id: Number(params[1]),
        user_id: params[2],
        quantity: Number(params[3]),
        status: 'Pending',
        failure_reason: null,
        processed_by: null,
        created_at: now,
        processed_at: null,
        updated_at: now,
      };
      bookings.set(b.id, b);
      return { rows: [{ ...b }] };
    }

    if (q.startsWith('SELECT b.id, b.event_id, e.title AS event_title')) {
      if (q.includes('WHERE b.id = $1')) {
        const b = bookings.get(params[0]);
        if (!b) return { rows: [] };
        const ev = events.get(b.event_id);
        const u = users.get(b.user_id);
        return {
          rows: [
            {
              ...b,
              event_title: ev?.title,
              event_venue: ev?.venue,
              event_date: ev?.event_date,
              user_name: u?.name,
            },
          ],
        };
      }
      if (q.includes('WHERE b.user_id = $1')) {
        const list = Array.from(bookings.values())
          .filter((b) => b.user_id === params[0])
          .map((b) => {
            const ev = events.get(b.event_id);
            return {
              ...b,
              event_title: ev?.title,
              event_venue: ev?.venue,
              event_date: ev?.event_date,
              price: ev?.price,
            };
          });
        return { rows: list };
      }
    }

    if (q.startsWith('SELECT id, event_id, user_id, quantity, status FROM bookings WHERE id = $1')) {
      const b = bookings.get(params[0]);
      return { rows: b ? [{ ...b }] : [] };
    }

    if (q.startsWith('SELECT id, title, available_tickets FROM events WHERE id = $1')) {
      const ev = events.get(Number(params[0]));
      return { rows: ev ? [{ id: ev.id, title: ev.title, available_tickets: ev.available_tickets }] : [] };
    }

    if (q.startsWith('UPDATE events SET available_tickets = $1')) {
      const ev = events.get(Number(params[1]));
      ev.available_tickets = Number(params[0]);
      ev.updated_at = new Date().toISOString();
      return { rows: [] };
    }

    if (q.startsWith("UPDATE bookings SET status = 'Confirmed'")) {
      const b = bookings.get(params[0]);
      b.status = 'Confirmed';
      b.failure_reason = null;
      b.processed_by = params[1];
      b.processed_at = new Date().toISOString();
      b.updated_at = new Date().toISOString();
      return { rows: [] };
    }

    if (q.startsWith("UPDATE bookings SET status = 'Rejected'")) {
      const b = bookings.get(params[0]);
      if (params.length === 1) {
        b.status = 'Rejected';
        b.failure_reason = 'Hệ thống hàng đợi (RabbitMQ) tạm thời không khả dụng.';
      } else {
        b.status = 'Rejected';
        b.failure_reason = params[1];
        b.processed_by = params[2];
      }
      b.processed_at = new Date().toISOString();
      b.updated_at = new Date().toISOString();
      return { rows: [] };
    }

    throw new Error(`Unhandled mock SQL: ${q}`);
  }

  return {
    events,
    bookings,
    ping: async () => true,
    query: (sql, params) => runQuery(sql, params),
    async getClient() {
      let releaseLock = null;
      return {
        async query(sql, params) {
          const trimmed = sql.trim();
          if (trimmed === 'BEGIN') {
            releaseLock = await acquireLock();
            return { rows: [] };
          }
          if (trimmed === 'COMMIT' || trimmed === 'ROLLBACK') {
            if (releaseLock) {
              releaseLock();
              releaseLock = null;
            }
            return { rows: [] };
          }
          return runQuery(sql, params);
        },
        release() {
          if (releaseLock) {
            releaseLock();
            releaseLock = null;
          }
        },
      };
    },
  };
}

function requestJson(server, method, path, body = null) {
  return new Promise((resolve, reject) => {
    const address = server.address();
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: address.port,
        path,
        method,
        headers: payload
          ? {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(payload),
            }
          : {},
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            body: data ? JSON.parse(data) : null,
          });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('Luồng đặt vé đầy đủ: API tạo Pending -> RabbitMQ -> Worker xác nhận -> Trừ vé & Tra cứu', async () => {
  const db = createMockDb();
  const queue = [];
  const mq = {
    isConnected: () => true,
    publishBookingRequest: async (msg) => {
      queue.push(msg);
      return true;
    },
  };

  const app = createApp({ db, mq });
  const server = app.listen(0);

  try {
    // 1. Tra cứu danh sách sự kiện
    const evListRes = await requestJson(server, 'GET', '/events');
    assert.equal(evListRes.status, 200);
    assert.equal(evListRes.body.events.length, 1);
    assert.equal(evListRes.body.events[0].available_tickets, 5);

    // 2. Gửi yêu cầu đặt 2 vé -> nhận 202 với status Pending
    const createRes = await requestJson(server, 'POST', '/bookings', {
      eventId: 1,
      userId: 'user-1',
      quantity: 2,
    });
    assert.equal(createRes.status, 202);
    assert.equal(createRes.body.booking.status, 'Pending');
    assert.equal(queue.length, 1);

    const bookingId = createRes.body.booking.id;

    // Số vé chưa bị trừ khi còn Pending
    const evBeforeWorker = await requestJson(server, 'GET', '/events/1');
    assert.equal(evBeforeWorker.body.available_tickets, 5);

    // 3. Worker xử lý message
    const workerResult = await processBookingMessage(queue[0], {
      db,
      workerId: 'worker-test-1',
      simulatedDelayMs: 0,
    });
    assert.equal(workerResult.outcome, 'Confirmed');
    assert.equal(workerResult.remainingTickets, 3);

    // 4. Kiểm tra Idempotency: nếu message bị RabbitMQ gửi lại lần 2 -> không trừ vé lần nữa
    const dupResult = await processBookingMessage(queue[0], {
      db,
      workerId: 'worker-test-2',
      simulatedDelayMs: 0,
    });
    assert.equal(dupResult.outcome, 'already_processed');

    // 5. Tra cứu trạng thái booking & danh sách vé của user
    const bookingRes = await requestJson(server, 'GET', `/bookings/${bookingId}`);
    assert.equal(bookingRes.status, 200);
    assert.equal(bookingRes.body.status, 'Confirmed');
    assert.equal(bookingRes.body.processed_by, 'worker-test-1');

    const userBookingsRes = await requestJson(server, 'GET', '/users/user-1/bookings');
    assert.equal(userBookingsRes.status, 200);
    assert.equal(userBookingsRes.body.total, 1);

    const evAfterWorker = await requestJson(server, 'GET', '/events/1');
    assert.equal(evAfterWorker.body.available_tickets, 3);
  } finally {
    server.close();
  }
});

test('Chống overselling khi nhiều yêu cầu đồng thời tranh chấp vé cuối cùng', async () => {
  const db = createMockDb();
  const queue = [];
  const mq = {
    isConnected: () => true,
    publishBookingRequest: async (msg) => {
      queue.push(msg);
      return true;
    },
  };

  const app = createApp({ db, mq });
  const server = app.listen(0);

  try {
    // Tạo 10 yêu cầu đặt mỗi yêu cầu 1 vé cho sự kiện #1 (chỉ có 5 vé)
    const bookingResponses = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        requestJson(server, 'POST', '/bookings', {
          eventId: 1,
          userId: `concurrent-user-${idx + 1}`,
          quantity: 1,
        })
      )
    );
    assert.equal(bookingResponses.every((r) => r.status === 202), true);
    assert.equal(queue.length, 10);

    // Giả lập nhiều worker xử lý đồng thời
    const results = await Promise.all(
      queue.map((msg, idx) =>
        processBookingMessage(msg, {
          db,
          workerId: `worker-${(idx % 3) + 1}`,
          simulatedDelayMs: 5,
        })
      )
    );

    const confirmedCount = results.filter((r) => r.outcome === 'Confirmed').length;
    const rejectedCount = results.filter((r) => r.outcome === 'Rejected').length;

    assert.equal(confirmedCount, 5);
    assert.equal(rejectedCount, 5);

    const evRes = await requestJson(server, 'GET', '/events/1');
    assert.equal(evRes.body.available_tickets, 0);
  } finally {
    server.close();
  }
});

test('Xử lý lỗi RabbitMQ khi tạo booking: trả 503 và cập nhật Rejected', async () => {
  const db = createMockDb();
  const mq = {
    isConnected: () => false,
    publishBookingRequest: async () => {
      throw new Error('Broker unreachable');
    },
  };

  const app = createApp({ db, mq });
  const server = app.listen(0);

  try {
    const res = await requestJson(server, 'POST', '/bookings', {
      eventId: 1,
      userId: 'user-1',
      quantity: 1,
    });
    assert.equal(res.status, 503);
    assert.equal(res.body.status, 'Rejected');

    const checkRes = await requestJson(server, 'GET', `/bookings/${res.body.bookingId}`);
    assert.equal(checkRes.status, 200);
    assert.equal(checkRes.body.status, 'Rejected');
  } finally {
    server.close();
  }
});
