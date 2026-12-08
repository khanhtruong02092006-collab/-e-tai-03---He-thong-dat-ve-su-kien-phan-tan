/**
 * Kịch bản kiểm thử End-to-End (E2E) & Concurrency Burst trên hệ thống thật (Docker Compose).
 * Yêu cầu hệ thống đang chạy tại http://localhost:3000 (docker compose up -d).
 */
import assert from 'node:assert/strict';

const API_BASE = process.env.API_BASE || 'http://127.0.0.1:3000';

async function api(path, options = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function waitForFinalStatus(bookingId, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const { status, data } = await api(`/bookings/${bookingId}`);
    assert.equal(status, 200);
    if (data.status !== 'Pending') return data;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timeout waiting for booking ${bookingId}`);
}

async function main() {
  console.log(`=== E2E Test against ${API_BASE} ===`);

  // 1. Health check
  const health = await api('/health');
  console.log('1. Health:', health.data);
  assert.equal(health.status, 200);
  assert.equal(health.data.status, 'ok');

  // 2. Tạo sự kiện mới với 5 vé để test sạch sẽ
  const createEv = await api('/events', {
    method: 'POST',
    body: JSON.stringify({
      title: `E2E Concurrency Test ${Date.now()}`,
      venue: 'Phòng Lab Phân Tán',
      totalTickets: 5,
      price: 120000,
    }),
  });
  assert.equal(createEv.status, 201);
  const eventId = createEv.data.id;
  console.log(`2. Created test event #${eventId} with 5 tickets`);

  // 3. Đặt 2 vé thành công
  const b1 = await api('/bookings', {
    method: 'POST',
    body: JSON.stringify({ eventId, userId: 'e2e-user-1', quantity: 2 }),
  });
  assert.equal(b1.status, 202);
  assert.equal(b1.data.booking.status, 'Pending');

  const b1Final = await waitForFinalStatus(b1.data.booking.id);
  console.log('3. Single booking result:', b1Final.status, 'worker=', b1Final.processed_by);
  assert.equal(b1Final.status, 'Confirmed');

  // Kiểm tra số vé còn lại phải là 3
  const evAfter1 = await api(`/events/${eventId}`);
  assert.equal(evAfter1.data.available_tickets, 3);

  // 4. Concurrency Burst: gửi 6 request x 1 vé cùng lúc cho 3 vé còn lại
  console.log('4. Sending 6 concurrent requests for 3 remaining tickets...');
  const burstResponses = await Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      api('/bookings', {
        method: 'POST',
        body: JSON.stringify({
          eventId,
          userId: `e2e-burst-${i + 1}`,
          quantity: 1,
        }),
      })
    )
  );
  for (const r of burstResponses) {
    assert.equal(r.status, 202);
  }

  const burstFinals = await Promise.all(
    burstResponses.map((r) => waitForFinalStatus(r.data.booking.id))
  );

  const confirmed = burstFinals.filter((b) => b.status === 'Confirmed').length;
  const rejected = burstFinals.filter((b) => b.status === 'Rejected').length;
  console.log(`   Burst result -> Confirmed: ${confirmed}, Rejected: ${rejected}`);
  assert.equal(confirmed, 3);
  assert.equal(rejected, 3);

  // 5. Kiểm tra số vé còn lại bằng 0
  const evFinal = await api(`/events/${eventId}`);
  assert.equal(evFinal.data.available_tickets, 0);

  // 6. Kiểm tra danh sách vé của e2e-user-1
  const userBookings = await api('/users/e2e-user-1/bookings');
  assert.equal(userBookings.status, 200);
  assert.ok(userBookings.data.bookings.some((b) => b.id === b1Final.id));

  console.log('=== ALL E2E TESTS PASSED ===');
}

main().catch((err) => {
  console.error('E2E Test failed:', err);
  process.exit(1);
});
