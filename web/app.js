const API_BASE =
  window.location.port === '8080'
    ? '/api'
    : `${window.location.protocol}//${window.location.hostname}:3000`;

let pollTimer = null;

const userIdInput = document.getElementById('userIdInput');
const refreshBtn = document.getElementById('refreshBtn');
const lookupInput = document.getElementById('lookupInput');
const lookupBtn = document.getElementById('lookupBtn');
const eventsList = document.getElementById('eventsList');
const bookingStatus = document.getElementById('bookingStatus');
const currentUserLabel = document.getElementById('currentUserLabel');
const bookingsBody = document.getElementById('bookingsBody');

function getUserId() {
  return userIdInput.value.trim() || 'user-1';
}

function escapeHtml(text) {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function formatMoney(vnd) {
  return vnd ? new Intl.NumberFormat('vi-VN').format(vnd) + ' đ' : 'Miễn phí';
}

function formatDate(iso) {
  return iso ? new Date(iso).toLocaleString('vi-VN') : '-';
}

function badgeHtml(status) {
  const cls =
    status === 'Confirmed'
      ? 'badge-confirmed'
      : status === 'Rejected'
      ? 'badge-rejected'
      : 'badge-pending';
  return `<span class="badge ${cls}">${escapeHtml(status)}</span>`;
}

async function api(path, options = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

async function loadEvents() {
  try {
    const events = await api('/events');
    if (events.length === 0) {
      eventsList.innerHTML = '<p class="muted">Chưa có sự kiện nào.</p>';
      return;
    }

    eventsList.innerHTML = events
      .map(
        (ev) => `
        <div class="event-item">
          <div class="event-header">
            <h3>${escapeHtml(ev.title)}</h3>
            <span class="badge ${ev.available_tickets > 0 ? 'badge-confirmed' : 'badge-rejected'}">
              Còn ${ev.available_tickets}/${ev.total_tickets} vé
            </span>
          </div>
          <div class="event-meta">
            ${escapeHtml(ev.venue)} &bull; ${formatDate(ev.event_date)} &bull; <strong>${formatMoney(ev.price)}</strong>
          </div>
          <form class="book-form" data-id="${ev.id}">
            <input type="number" min="1" max="50" value="1" />
            <button type="submit" class="btn btn-primary">Đặt vé</button>
          </form>
        </div>
      `
      )
      .join('');

    eventsList.querySelectorAll('.book-form').forEach((form) => {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const eventId = Number(form.dataset.id);
        const quantity = Number(form.querySelector('input').value || 1);
        await createBooking(eventId, quantity);
      });
    });
  } catch (err) {
    eventsList.innerHTML = `<p class="muted">Lỗi tải sự kiện: ${escapeHtml(err.message)}</p>`;
  }
}

function renderStatus(b) {
  bookingStatus.innerHTML = `
    <div class="status-box">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
        <strong> Trạng thái đơn vé</strong>
        ${badgeHtml(b.status)}
      </div>
      <div>Mã vé: <code>${escapeHtml(b.id)}</code></div>
      <div>Sự kiện: #${b.event_id} ${b.event_title ? '- ' + escapeHtml(b.event_title) : ''}</div>
      <div>Người đặt: <code>${escapeHtml(b.user_id)}</code> &bull; Số lượng: <strong>${b.quantity}</strong></div>
      ${b.failure_reason ? `<div style="color:#b91c1c;margin-top:4px;">Lý do: ${escapeHtml(b.failure_reason)}</div>` : ''}
    </div>
  `;
}

async function createBooking(eventId, quantity) {
  try {
    const booking = await api('/bookings', {
      method: 'POST',
      body: JSON.stringify({ eventId, userId: getUserId(), quantity }),
    });
    renderStatus(booking);
    await loadUserBookings();
    pollBooking(booking.id);
  } catch (err) {
    bookingStatus.innerHTML = `<div class="status-box">Lỗi: ${escapeHtml(err.message)}</div>`;
  }
}

function pollBooking(id) {
  if (pollTimer) clearInterval(pollTimer);
  let count = 0;

  pollTimer = setInterval(async () => {
    count++;
    try {
      const b = await api(`/bookings/${id}`);
      renderStatus(b);
      if (b.status !== 'Pending' || count >= 30) {
        clearInterval(pollTimer);
        pollTimer = null;
        loadEvents();
        loadUserBookings();
      }
    } catch {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }, 500);
}

async function loadUserBookings() {
  const userId = getUserId();
  currentUserLabel.textContent = userId;
  try {
    const rows = await api(`/users/${encodeURIComponent(userId)}/bookings`);
    if (rows.length === 0) {
      bookingsBody.innerHTML = '<tr><td colspan="6" class="muted">Chưa có vé nào.</td></tr>';
      return;
    }

    bookingsBody.innerHTML = rows
      .map(
        (b) => `
        <tr>
          <td><code>${escapeHtml(b.id)}</code></td>
          <td>${escapeHtml(b.event_title)}</td>
          <td>${b.quantity}</td>
          <td>${badgeHtml(b.status)}</td>
          <td>${b.failure_reason ? escapeHtml(b.failure_reason) : '-'}</td>
          <td>${formatDate(b.created_at)}</td>
        </tr>
      `
      )
      .join('');
  } catch (err) {
    bookingsBody.innerHTML = `<tr><td colspan="6" class="muted">Lỗi: ${escapeHtml(err.message)}</td></tr>`;
  }
}

userIdInput.addEventListener('change', loadUserBookings);
refreshBtn.addEventListener('click', () => {
  loadEvents();
  loadUserBookings();
});

lookupBtn.addEventListener('click', async () => {
  const id = lookupInput.value.trim();
  if (!id) return;
  try {
    const b = await api(`/bookings/${encodeURIComponent(id)}`);
    renderStatus(b);
    if (b.status === 'Pending') pollBooking(b.id);
  } catch (err) {
    bookingStatus.innerHTML = `<div class="status-box">Lỗi: ${escapeHtml(err.message)}</div>`;
  }
});

loadEvents();
loadUserBookings();
