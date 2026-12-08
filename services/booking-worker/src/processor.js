export async function processBookingMessage(
  payload,
  { db, workerId = 'worker-1', simulatedDelayMs = 0 }
) {
  if (!payload || !payload.bookingId) {
    throw new Error('INVALID_PAYLOAD: Missing bookingId');
  }

  // Mô phỏng thời gian kiểm tra / xác nhận phía sau (async background verification)
  if (simulatedDelayMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, simulatedDelayMs));
  }

  const client = await db.getClient();
  try {
    await client.query('BEGIN');

    // Khóa bản ghi booking để đảm bảo idempotency khi message bị gửi lặp
    const bookingRes = await client.query(
      `SELECT id, event_id, user_id, quantity, status
       FROM bookings
       WHERE id = $1
       FOR UPDATE`,
      [payload.bookingId]
    );

    if (bookingRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return {
        outcome: 'not_found',
        bookingId: payload.bookingId,
      };
    }

    const booking = bookingRes.rows[0];

    // Idempotency guard: nếu đã xử lý trước đó thì bỏ qua an toàn
    if (booking.status !== 'Pending') {
      await client.query('COMMIT');
      return {
        outcome: 'already_processed',
        bookingId: booking.id,
        status: booking.status,
      };
    }

    // Khóa bản ghi sự kiện (row-level lock) để tránh race condition / overselling
    const eventRes = await client.query(
      `SELECT id, title, available_tickets
       FROM events
       WHERE id = $1
       FOR UPDATE`,
      [booking.event_id]
    );

    if (eventRes.rows.length === 0) {
      const reason = 'Sự kiện không tồn tại.';
      await client.query(
        `UPDATE bookings
         SET status = 'Rejected',
             failure_reason = $2,
             processed_by = $3,
             processed_at = NOW(),
             updated_at = NOW()
         WHERE id = $1`,
        [booking.id, reason, workerId]
      );
      await client.query('COMMIT');
      return {
        outcome: 'Rejected',
        bookingId: booking.id,
        reason,
      };
    }

    const event = eventRes.rows[0];

    if (event.available_tickets >= booking.quantity) {
      // Đủ vé: trừ số vé còn lại và xác nhận đặt vé
      const remaining = event.available_tickets - booking.quantity;
      await client.query(
        `UPDATE events
         SET available_tickets = $1,
             updated_at = NOW()
         WHERE id = $2`,
        [remaining, event.id]
      );

      await client.query(
        `UPDATE bookings
         SET status = 'Confirmed',
             failure_reason = NULL,
             processed_by = $2,
             processed_at = NOW(),
             updated_at = NOW()
         WHERE id = $1`,
        [booking.id, workerId]
      );

      await client.query('COMMIT');
      return {
        outcome: 'Confirmed',
        bookingId: booking.id,
        eventId: event.id,
        quantity: booking.quantity,
        remainingTickets: remaining,
        workerId,
      };
    } else {
      // Không đủ vé: từ chối yêu cầu
      const reason = `Không đủ vé: yêu cầu ${booking.quantity}, còn lại ${event.available_tickets}.`;
      await client.query(
        `UPDATE bookings
         SET status = 'Rejected',
             failure_reason = $2,
             processed_by = $3,
             processed_at = NOW(),
             updated_at = NOW()
         WHERE id = $1`,
        [booking.id, reason, workerId]
      );

      await client.query('COMMIT');
      return {
        outcome: 'Rejected',
        bookingId: booking.id,
        eventId: event.id,
        quantity: booking.quantity,
        availableTickets: event.available_tickets,
        reason,
        workerId,
      };
    }
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // ignore rollback failure
    }
    throw err;
  } finally {
    client.release();
  }
}
