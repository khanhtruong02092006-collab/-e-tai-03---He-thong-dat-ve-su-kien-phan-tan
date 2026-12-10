# BÁO CÁO BÀI TẬP LỚN: HỆ THỐNG PHÂN TÁN
## Đề tài 03 — Hệ thống đặt vé sự kiện phân tán

---

## 1. Giới thiệu đề tài

Hệ thống đặt vé sự kiện cho phép người dùng xem danh sách sự kiện, gửi yêu cầu đặt vé và theo dõi trạng thái xử lý. Quá trình kiểm tra tồn kho và xác nhận vé được tách sang xử lý bất đồng bộ qua hàng đợi thông điệp **RabbitMQ** nhằm giảm tải cho tầng API và đảm bảo tính nhất quán dữ liệu khi có nhiều người đặt vé cùng lúc.

### Các chức năng chính
1. Tra cứu danh sách sự kiện và số vé còn lại (`GET /events`, `GET /events/{id}`).
2. Gửi yêu cầu đặt vé (`POST /bookings`).
3. Lưu yêu cầu đặt vé vào cơ sở dữ liệu với trạng thái `Pending`.
4. Đưa yêu cầu xác nhận vé vào hàng đợi `booking_queue` trên RabbitMQ.
5. `Booking Worker` nhận thông điệp, kiểm tra số lượng vé còn lại và chuyển trạng thái sang `Confirmed` hoặc `Rejected`.
6. Cập nhật trừ số vé còn lại khi đặt vé thành công.
7. Tra cứu trạng thái yêu cầu đặt vé (`GET /bookings/{id}`).
8. Tra cứu danh sách vé của một người dùng (`GET /users/{userId}/bookings`).

---

## 2. Kiến trúc hệ thống

```mermaid
flowchart LR
    C[Client / Web UI :8080] -->|HTTP REST| API[Ticket API :3000]
    API -->|INSERT Pending / SELECT| DB[(PostgreSQL :5432)]
    API -->|sendToQueue| MQ[[RabbitMQ :5672<br/>booking_queue]]
    MQ -->|consume| W[Booking Worker]
    W -->|Transaction FOR UPDATE| DB
```

### Vai trò các thành phần
- **Web Client (`web/`)**: Giao diện người dùng chạy trên Nginx, gọi REST API để hiển thị sự kiện, gửi yêu cầu đặt vé và tự động kiểm tra trạng thái đơn vé cho đến khi hoàn tất.
- **Ticket API (`services/ticket-api`)**: Kiểm tra dữ liệu đầu vào, lưu bản ghi đặt vé ở trạng thái `Pending` vào PostgreSQL, gửi `bookingId` vào RabbitMQ và phản hồi ngay `202 Accepted`.
- **RabbitMQ**: Hàng đợi bền vững (`durable: true`, message `persistent: true`) lưu giữ yêu cầu đặt vé và phân phối tuần tự cho các Worker (`prefetch = 1`).
- **Booking Worker (`services/booking-worker`)**: Xử lý bất đồng bộ từng yêu cầu đặt vé trong giao dịch PostgreSQL, kiểm tra số vé còn lại và cập nhật kết quả.
- **PostgreSQL (`db/init.sql`)**: Quản lý dữ liệu `users`, `events`, `bookings` và đảm bảo toàn vẹn dữ liệu.

---

## 3. Luồng xử lý đặt vé bất đồng bộ

```mermaid
sequenceDiagram
    actor User as Client
    participant API as Ticket API
    participant DB as PostgreSQL
    participant MQ as RabbitMQ
    participant Worker as Booking Worker

    User->>API: POST /bookings {eventId, userId, quantity}
    API->>DB: INSERT bookings (status = 'Pending')
    API->>MQ: Gửi message {bookingId} vào booking_queue
    API-->>User: 202 Accepted (status = 'Pending')

    MQ->>Worker: Phân phối message
    Worker->>DB: BEGIN + SELECT booking FOR UPDATE
    Worker->>DB: SELECT event FOR UPDATE
    alt available_tickets >= quantity
        Worker->>DB: Trừ available_tickets & UPDATE status = 'Confirmed'
    else Không đủ vé
        Worker->>DB: UPDATE status = 'Rejected' + failure_reason
    end
    Worker->>DB: COMMIT
    Worker->>MQ: ack(msg)

    User->>API: GET /bookings/{id}
    API-->>User: Trả về trạng thái Confirmed / Rejected
```

---

## 4. Thiết kế Cơ sở dữ liệu & Xử lý đồng thời

### 4.1. Cấu trúc bảng dữ liệu
- **`users`**: `id` (PK), `name`, `email`, `created_at`.
- **`events`**: `id` (PK), `title`, `description`, `venue`, `event_date`, `total_tickets`, `available_tickets`, `price`, `created_at`.
- **`bookings`**: `id` (UUID, PK), `event_id` (FK), `user_id` (FK), `quantity`, `status` (`Pending` | `Confirmed` | `Rejected`), `failure_reason`, `created_at`, `processed_at`.

### 4.2. Xử lý tranh chấp đồng thời & Idempotency
- **Chống bán vượt số lượng vé (Anti-overselling)**: Trong `Booking Worker`, câu lệnh `SELECT id, available_tickets FROM events WHERE id = $1 FOR UPDATE` khóa dòng sự kiện trong suốt transaction. Khi chạy nhiều Worker song song, các giao dịch đặt cùng một sự kiện sẽ lần lượt kiểm tra và trừ vé chính xác, kết hợp ràng buộc `CHECK (available_tickets >= 0)` trên PostgreSQL.
- **Idempotency**: Trước khi trừ vé, Worker khóa dòng booking và kiểm tra `if (booking.status !== 'Pending') return;`. Nếu RabbitMQ gửi lặp thông điệp, hệ thống không trừ vé hai lần.

---

## 5. Triển khai & Kiểm thử

1. **Khởi chạy hệ thống bằng Docker Compose**:
   ```bash
   docker compose up -d --build
   ```
2. **Mở rộng nhiều Worker chạy song song**:
   ```bash
   docker compose up -d --build --scale booking-worker=3
   ```
3. **Kiểm thử tự động**:
   Chạy `node scripts/test-e2e.js` để kiểm tra toàn bộ 5 API từ bước xem sự kiện, tạo yêu cầu `Pending`, đợi Worker xác nhận `Confirmed` tới tra cứu danh sách vé của người dùng.
