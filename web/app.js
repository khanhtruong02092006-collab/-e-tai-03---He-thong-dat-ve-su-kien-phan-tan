// Khi chạy qua Nginx (port 8080) dùng /api, khi mở trực tiếp qua API hoặc dev server khác có thể fallback sang localhost:3000
const API_BASE =
  window.location.port === '8080' || window.location.pathname.startsWith('/api')
    ? '/api'
    : `${window.location.protocol}//${window.location.hostname}:3000`;

const state = {
  events: [],
  activePollTimer: null,
};

const els = {
  healthBadge: document.getElementById('healthBadge'),
  userIdInput: document.getElementById('userIdInput'),
  userPresetSelect: document.getElementById('userPresetSelect'),
  refreshAllBtn: document.getElementById('refreshAllBtn'),
  bookingLookupInput: document.getElementById('bookingLookupInput'),
  lookupBookingBtn: document.getElementById('lookupBookingBtn'),
  eventsList: document.getElementById('eventsList'),
  eventCount: document.getElementById('eventCount'),
  liveTracker: document.getElementById('liveTracker'),
  burstEventSelect: document.getElementById('burstEventSelect'),
  burstCountInput: document.getElementById('burstCountInput'),
  burstQtyInput: document.getElementById('burstQtyInput'),
  runBurstBtn: document.getElementById('runBurstBtn'),
  burstResults: document.getElementById('burstResults'),
  activeUserLabel: document.getElementById('activeUserLabel'),
  userBookingCount: document.getElementById('userBookingCount'),
  userBookingsBody: document.getElementById('userBookingsBody'),
};

function getUserId() {
  return els.userIdInput.value.trim() || 'user-1';
}

function formatMoney(vnd) {
  if (!vnd) return 'Miễn phí';
  return new Intl.NumberFormat('vi-VN').format(vnd) + ' đ';
}

function formatDate(iso) {
  if (!iso) return '-';
  return new Date(iso).toLocaleString('vi-VN');
}

function statusBadge(status) {
  const normalized = (status || 'Pending').toLowerCase();
  const cls =
    normalized === 'confirmed'
      ? 'badge-confirmed'
      : normalized === 'rejected'
      ? 'badge-rejected'
      : 'badge-pending';
  return `<span class="badge ${cls}">${status}</span>`;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

async function apiFetch(path, options = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

async function checkHealth() {
  try {
    const data = await apiFetch('/health');
    if (data.status === 'ok') {
      els.healthBadge.className = 'badge badge-confirmed';
      els.healthBadge.textContent = 'API + DB + RabbitMQ: Sẵn sàng';
    } else {
      els.healthBadge.className = 'badge badge-pending';
      els.healthBadge.textContent = `Trạng thái: ${data.status}`;
    }
  } catch {
    els.healthBadge.className = 'badge badge-rejected';
    els.healthBadge.textContent = 'Mất kết nối Ticket API';
  }
}

async function loadEvents() {
  try {
    const data = await apiFetch('/events');
    state.events = data.events || [];
    els.eventCount.textContent = `${state.events.length} sự kiện`;
    renderEvents();
    renderBurstEventOptions();
  } catch (err) {
    els.eventsList.innerHTML = `<p class="muted">Lỗi tải sự kiện: ${escapeHtml(err.message)}</p>`;
  }
}

function renderBurstEventOptions() {
  const prev = els.burstEventSelect.value;
  els.burstEventSelect.innerHTML = state.events
    .map(
      (ev) =>
        `<option value="${ev.id}">#${ev.id} - ${escapeHtml(ev.title)} (còn ${ev.available_tickets}/${ev.total_tickets})</option>`
    )
    .join('');
  if (prev && state.events.some((e) => String(e.id) === prev)) {
    els.burstEventSelect.value = prev;
  } else if (state.events.length > 0) {
    // Ưu tiên chọn sự kiện có ít vé (VD sự kiện #4) để demo dễ thấy hết vé
    const limited = state.events.find((e) => e.total_tickets <= 10) || state.events[0];
    els.burstEventSelect.value = String(limited.id);
  }
}

function renderEvents() {
  if (state.events.length === 0) {
    els.eventsList.innerHTML = '<p class="muted">Chưa có sự kiện nào.</p>';
    return;
  }

  els.eventsList.innerHTML = state.events
    .map((ev) => {
      const pct = ev.total_tickets > 0 ? Math.round((ev.available_tickets / ev.total_tickets) * 100) : 0;
      const barClass = ev.available_tickets === 0 ? 'empty' : pct <= 25 ? 'low' : '';
      return `
        <div class="event-card">
          <div class="event-top">
            <div>
              <h3 class="event-title">#${ev.id} &middot; ${escapeHtml(ev.title)}</h3>
              <div class="event-meta">
                ${escapeHtml(ev.venue)} &bull; ${formatDate(ev.event_date)} &bull; <strong>${formatMoney(ev.price)}</strong>
              </div>
            </div>
            <span class="badge ${ev.available_tickets > 0 ? 'badge-confirmed' : 'badge-rejected'}">
              Còn ${ev.available_tickets}/${ev.total_tickets} vé
            </span>
          </div>
          ${ev.description ? `<p class="small muted">${escapeHtml(ev.description)}</p>` : ''}
          <div class="progress-wrap">
            <div class="progress-bar ${barClass}" style="width: ${pct}%"></div>
          </div>
          <div class="event-actions">
            <span class="small muted">Đặt với <code>${escapeHtml(getUserId())}</code></span>
            <form class="book-form" data-event-id="${ev.id}">
              <input type="number" min="1" max="50" value="1" aria-label="Số lượng vé" />
              <button type="submit" class="btn btn-primary">Đặt vé</button>
            </form>
          </div>
        </div>
      `;
    })
    .join('');

  els.eventsList.querySelectorAll('.book-form').forEach((form) => {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const eventId = Number(form.dataset.eventId);
      const quantity = Number(form.querySelector('input').value || 1);
      await submitBooking(eventId, quantity);
    });
  });
}

async function submitBooking(eventId, quantity) {
  try {
    const res = await apiFetch('/bookings', {
      method: 'POST',
      body: JSON.stringify({
        eventId,
        userId: getUserId(),
        quantity,
      }),
    });
    const booking = res.booking;
    renderTracker(booking);
    await loadUserBookings();
    pollBookingStatus(booking.id);
  } catch (err) {
    els.liveTracker.innerHTML = `<div class="tracker-box"><strong>Lỗi đặt vé:</strong> ${escapeHtml(err.message)}</div>`;
  }
}

function renderTracker(booking) {
  els.liveTracker.innerHTML = `
    <div class="tracker-box">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
        <strong>Booking <code>${escapeHtml(booking.id.slice(0, 8))}...</code></strong>
        ${statusBadge(booking.status)}
      </div>
      <div class="small muted" style="margin-top:8px;">
        <div>ID đầy đủ: <code>${escapeHtml(booking.id)}</code></div>
        <div>Sự kiện: #${booking.event_id} ${booking.event_title ? '- ' + escapeHtml(booking.event_title) : ''}</div>
        <div>Người đặt: <code>${escapeHtml(booking.user_id)}</code> &bull; Số lượng: <strong>${booking.quantity}</strong></div>
        ${booking.processed_by ? `<div>Worker xử lý: <code>${escapeHtml(booking.processed_by)}</code></div>` : ''}
        ${booking.failure_reason ? `<div style="color:#f87171;">Lý do: ${escapeHtml(booking.failure_reason)}</div>` : ''}
      </div>
    </div>
  `;
}

function pollBookingStatus(bookingId) {
  if (state.activePollTimer) {
    clearInterval(state.activePollTimer);
  }

  let attempts = 0;
  state.activePollTimer = setInterval(async () => {
    attempts++;
    try {
      const booking = await apiFetch(`/bookings/${bookingId}`);
      renderTracker(booking);
      if (booking.status !== 'Pending' || attempts >= 40) {
        clearInterval(state.activePollTimer);
        state.activePollTimer = null;
        await Promise.all([loadEvents(), loadUserBookings()]);
      }
    } catch {
      clearInterval(state.activePollTimer);
      state.activePollTimer = null;
    }
  }, 400);
}

async function loadUserBookings() {
  const userId = getUserId();
  els.activeUserLabel.textContent = userId;
  try {
    const data = await apiFetch(`/users/${encodeURIComponent(userId)}/bookings`);
    const rows = data.bookings || [];
    els.userBookingCount.textContent = `${rows.length} yêu cầu`;

    if (rows.length === 0) {
      els.userBookingsBody.innerHTML =
        '<tr><td colspan="7" class="muted">Người dùng này chưa có yêu cầu đặt vé nào.</td></tr>';
      return;
    }

    els.userBookingsBody.innerHTML = rows
      .map(
        (b) => `
        <tr>
          <td><code>${escapeHtml(b.id.slice(0, 8))}...</code></td>
          <td>#${b.event_id} &middot; ${escapeHtml(b.event_title)}</td>
          <td><strong>${b.quantity}</strong></td>
          <td>${statusBadge(b.status)}</td>
          <td>${b.processed_by ? `<code>${escapeHtml(b.processed_by)}</code>` : '-'}</td>
          <td>${b.failure_reason ? escapeHtml(b.failure_reason) : '-'}</td>
          <td class="small muted">${formatDate(b.created_at)}</td>
        </tr>
      `
      )
      .join('');
  } catch (err) {
    els.userBookingsBody.innerHTML = `<tr><td colspan="7" class="muted">Lỗi: ${escapeHtml(err.message)}</td></tr>`;
  }
}

async function runBurstTest() {
  const eventId = Number(els.burstEventSelect.value);
  const count = Math.min(30, Math.max(2, Number(els.burstCountInput.value || 8)));
  const quantity = Math.min(10, Math.max(1, Number(els.burstQtyInput.value || 1)));
  if (!eventId) return;

  els.runBurstBtn.disabled = true;
  els.burstResults.innerHTML = `<p class="muted">Đang gửi ${count} request đồng thời vào sự kiện #${eventId}...</p>`;

  try {
    const responses = await Promise.all(
      Array.from({ length: count }, (_, idx) =>
        apiFetch('/bookings', {
          method: 'POST',
          body: JSON.stringify({
            eventId,
            userId: `${getUserId()}-burst-${idx + 1}`,
            quantity,
          }),
        })
      )
    );
    const ids = responses.map((r) => r.booking.id);

    els.burstResults.innerHTML = `<p class="muted">Đã tạo ${ids.length} booking (Pending). Đang chờ Worker xử lý...</p>`;

    // Poll cho tới khi tất cả hoàn tất
    let finalBookings = [];
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 450));
      finalBookings = await Promise.all(ids.map((id) => apiFetch(`/bookings/${id}`)));
      if (finalBookings.every((b) => b.status !== 'Pending')) break;
    }

    const confirmed = finalBookings.filter((b) => b.status === 'Confirmed').length;
    const rejected = finalBookings.filter((b) => b.status === 'Rejected').length;
    const pending = finalBookings.filter((b) => b.status === 'Pending').length;

    els.burstResults.innerHTML = `
      <div class="tracker-box">
        <strong>Kết quả Burst Test (${count} request x ${quantity} vé):</strong>
        <div style="margin-top:6px;display:flex;gap:8px;flex-wrap:wrap;">
          <span class="badge badge-confirmed">Confirmed: ${confirmed}</span>
          <span class="badge badge-rejected">Rejected: ${rejected}</span>
          ${pending ? `<span class="badge badge-pending">Pending: ${pending}</span>` : ''}
        </div>
      </div>
    `;

    await Promise.all([loadEvents(), loadUserBookings()]);
  } catch (err) {
    els.burstResults.innerHTML = `<p style="color:#f87171;">Lỗi Burst Test: ${escapeHtml(err.message)}</p>`;
  } finally {
    els.runBurstBtn.disabled = false;
  }
}

// Event listeners
els.userPresetSelect.addEventListener('change', () => {
  els.userIdInput.value = els.userPresetSelect.value;
  loadUserBookings();
  renderEvents();
});

els.userIdInput.addEventListener('change', () => {
  loadUserBookings();
  renderEvents();
});

els.refreshAllBtn.addEventListener('click', () => {
  checkHealth();
  loadEvents();
  loadUserBookings();
});

els.lookupBookingBtn.addEventListener('click', async () => {
  const id = els.bookingLookupInput.value.trim();
  if (!id) return;
  try {
    const booking = await apiFetch(`/bookings/${encodeURIComponent(id)}`);
    renderTracker(booking);
    if (booking.status === 'Pending') {
      pollBookingStatus(booking.id);
    }
  } catch (err) {
    els.liveTracker.innerHTML = `<div class="tracker-box">Không tìm thấy: ${escapeHtml(err.message)}</div>`;
  }
});

els.runBurstBtn.addEventListener('click', runBurstTest);

// Khởi tạo
checkHealth();
loadEvents();
loadUserBookings();
