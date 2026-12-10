# Đề tài 03 — Hệ thống đặt vé sự kiện phân tán

Hệ thống đặt vé sự kiện xử lý bất đồng bộ qua RabbitMQ, sử dụng **Node.js (Express)**, **RabbitMQ**, **PostgreSQL** và **Docker Compose**.

## 1. Kiến trúc hệ thống

```text
Client (Web UI :8080) -> Ticket API (:3000) -> RabbitMQ (:5672) -> Booking Worker -> PostgreSQL (:5432)
                               |                                                         ^
                               +---------------------------------------------------------+
```

## 2. Cấu trúc thư mục

```text
├── docker-compose.yml          # Cấu hình chạy toàn bộ hệ thống
├── db/
│   └── init.sql                # Tạo bảng PostgreSQL và dữ liệu mẫu
├── services/
│   ├── ticket-api/             # REST API (tạo đơn Pending + gửi message RabbitMQ)
│   └── booking-worker/         # Worker đọc queue, kiểm tra tồn kho và xác nhận/từ chối
├── web/                        # Giao diện người dùng (HTML/CSS/JS + Nginx)
├── scripts/
│   └── test-e2e.js             # Script kiểm thử luồng API thực tế
└── docs/
    └── BAO_CAO_BTL.md          # Báo cáo bài tập lớn
```

## 3. Cách chạy hệ thống

Mở Docker Desktop, sau đó chạy lệnh tại thư mục dự án:

```bash
docker compose up -d --build
```

*(Nếu muốn chạy nhiều Worker song song: `docker compose up -d --build --scale booking-worker=3`)*

Sau khi khởi động xong:
- **Giao diện Web**: http://127.0.0.1:8080
- **Ticket API**: http://127.0.0.1:3000/events
- **RabbitMQ Management**: http://127.0.0.1:15672 (`guest` / `guest`)

## 4. Danh sách API

| Phương thức | Endpoint | Mô tả |
|---|---|---|
| `GET` | `/events` | Danh sách sự kiện và số vé còn lại |
| `GET` | `/events/{id}` | Chi tiết một sự kiện |
| `POST` | `/bookings` | Tạo yêu cầu đặt vé (`{ "eventId": 1, "userId": "user-1", "quantity": 2 }`) |
| `GET` | `/bookings/{id}` | Tra cứu trạng thái đặt vé (`Pending` / `Confirmed` / `Rejected`) |
| `GET` | `/users/{userId}/bookings` | Tra cứu danh sách vé của một người dùng |

Chạy kiểm thử tự động khi Docker đang bật:
```bash
node scripts/test-e2e.js
```
