# Đề tài 03 — Hệ thống đặt vé sự kiện phân tán

Hệ thống đặt vé sự kiện theo kiến trúc phân tán bất đồng bộ sử dụng **Node.js (Express)**, **RabbitMQ**, **PostgreSQL** và **Docker Compose**, kèm giao diện Web UI trực quan và bộ kiểm thử tự động (bao gồm kiểm thử tranh chấp đồng thời / race condition).

---

## 1. Kiến trúc hệ thống

```text
Client (Web UI :8080)
   │
   ▼
Ticket API (:3000) ──► RabbitMQ (:5672 / UI :15672) ──► Booking Worker(s)
   │                                                            │
   └────────────────────────► PostgreSQL (:5432) ◄──────────────┘
```

- **Ticket API** (`services/ticket-api`): Cung cấp REST API, tạo yêu cầu đặt vé với trạng thái `Pending`, đẩy yêu cầu vào RabbitMQ (sử dụng ConfirmChannel).
- **RabbitMQ**: Lưu trữ hàng đợi `booking.requests` (`durable`) cùng Dead-Letter Queue `booking.dlq`, phân phối công việc cho các Booking Worker.
- **Booking Worker** (`services/booking-worker`): Nhận message từ RabbitMQ (`prefetch=1`), thực hiện giao dịch PostgreSQL với khóa mức dòng (`SELECT ... FOR UPDATE`), kiểm tra tồn kho, xác nhận (`Confirmed`) hoặc từ chối (`Rejected`), và trừ `available_tickets`. Hỗ trợ idempotency và retry/DLQ.
- **PostgreSQL** (`db/init.sql`): Lưu trữ `users`, `events`, `bookings` và dữ liệu mẫu sẵn sàng demo.
- **Web UI** (`web/`): Giao diện xem sự kiện, đặt vé, theo dõi trạng thái `Pending -> Confirmed/Rejected` theo thời gian thực, xem lịch sử vé theo `userId` và chạy Burst Test.

---

## 2. Cấu trúc thư mục

```text
├── docker-compose.yml          # Khởi chạy toàn bộ hệ thống phân tán
├── .env.example                # Biến môi trường mẫu
├── db/
│   └── init.sql                # Schema PostgreSQL + dữ liệu mẫu
├── services/
│   ├── ticket-api/             # REST API Service
│   └── booking-worker/         # Asynchronous Worker Service
├── web/                        # Web Client + Nginx reverse proxy
├── scripts/
│   ├── test-unit.js            # Unit & concurrency tests (chạy không cần Docker)
│   └── test-e2e.js             # Kiểm thử End-to-End trên Docker Compose
└── docs/
    ├── API_SPEC.md             # Đặc tả API & RabbitMQ message
    └── BAO_CAO_BTL.md          # Báo cáo bài tập lớn chi tiết
```

---

## 3. Hướng dẫn chạy hệ thống (Docker Compose)

### Bước 1: Khởi động toàn bộ hệ thống
Đảm bảo Docker Desktop đang chạy, sau đó mở terminal tại thư mục dự án:

```bash
docker compose up -d --build
```

Hoặc chạy với **3 Booking Worker song song** để demo mở rộng ngang:

```bash
docker compose up -d --build --scale booking-worker=3
```

### Bước 2: Truy cập các giao diện
- **Web Client (UI đặt vé & demo)**: http://localhost:8080
- **Ticket API**: http://localhost:3000/events
- **API Healthcheck**: http://localhost:3000/health
- **RabbitMQ Management UI**: http://localhost:15672 (tài khoản `guest` / `guest`)

---

## 4. Kiểm thử nhanh bằng `curl` hoặc PowerShell

### 4.1. Tra cứu danh sách sự kiện & số vé còn lại
```bash
curl http://localhost:3000/events
curl http://localhost:3000/events/4
```

### 4.2. Gửi yêu cầu đặt vé (trạng thái khởi tạo `Pending`)
```bash
curl -X POST http://localhost:3000/bookings \
  -H "Content-Type: application/json" \
  -d '{"eventId": 4, "userId": "user-1", "quantity": 2}'
```

### 4.3. Tra cứu trạng thái yêu cầu đặt vé
```bash
curl http://localhost:3000/bookings/<BOOKING_ID>
```

### 4.4. Tra cứu danh sách vé của một người dùng
```bash
curl http://localhost:3000/users/user-1/bookings
```

---

## 5. Chạy bộ kiểm thử tự động

### Unit & Concurrency Tests (không cần Docker)
```bash
node --test scripts/test-unit.js
```

### End-to-End Test (khi Docker Compose đang chạy)
```bash
node scripts/test-e2e.js
```

---

## 6. Tài liệu kèm theo
- Báo cáo bài tập lớn chi tiết: [docs/BAO_CAO_BTL.md](docs/BAO_CAO_BTL.md)
- Đặc tả API & Message Queue: [docs/API_SPEC.md](docs/API_SPEC.md)
