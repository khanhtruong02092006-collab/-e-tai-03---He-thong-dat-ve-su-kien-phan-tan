import assert from 'node:assert/strict';

const API_BASE = process.env.API_BASE || 'http://127.0.0.1:3000';

async function api(path, options = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  return { status: res.status, data: await res.json() };
}

async function waitForProcessed(bookingId) {
  for (let i = 0; i < 30; i++) {
    const { data } = await api(`/bookings/${bookingId}`);
    if (data.status !== 'Pending') return data;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error('Timeout waiting for worker');
}

async function main() {
  console.log('1. GET /events');
  const eventsRes = await api('/events');
  assert.equal(eventsRes.status, 200);
  assert.ok(Array.isArray(eventsRes.data) && eventsRes.data.length > 0);

  const event = eventsRes.data.find((e) => e.available_tickets >= 2) || eventsRes.data[0];
  console.log(`2. GET /events/${event.id} (available: ${event.available_tickets})`);
  const detailRes = await api(`/events/${event.id}`);
  assert.equal(detailRes.status, 200);

  console.log('3. POST /bookings');
  const createRes = await api('/bookings', {
    method: 'POST',
    body: JSON.stringify({ eventId: event.id, userId: 'user-1', quantity: 1 }),
  });
  assert.equal(createRes.status, 202);
  assert.equal(createRes.data.status, 'Pending');

  console.log('4. GET /bookings/:id (waiting for worker...)');
  const finalBooking = await waitForProcessed(createRes.data.id);
  console.log('   Result:', finalBooking.status);
  assert.equal(finalBooking.status, 'Confirmed');

  console.log('5. GET /users/user-1/bookings');
  const userBookings = await api('/users/user-1/bookings');
  assert.equal(userBookings.status, 200);
  assert.ok(userBookings.data.some((b) => b.id === finalBooking.id));

  console.log('ALL TESTS PASSED!');
}

main().catch((err) => {
  console.error('Test failed:', err);
  process.exit(1);
});
