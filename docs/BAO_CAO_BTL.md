# BÁO CÁO BÀI TẬP LỚN: HỆ THỐNG PHÂN TÁN
## Đề tài 03 — Hệ thống đặt vé sự kiện phân tán

---

## Chương 1. Giới thiệu & Phân tích bài toán

### 1.1. Bối cảnh và mục tiêu
Trong các hệ thống bán vé sự kiện trực tuyến (concert, hội thảo, giải đấu thể thao), lưu lượng truy cập thường tăng đột biến vào thời điểm mở bán. Nếu toàn bộ quá trình kiểm tra tồn kho, thanh toán/xác nhận và cập nhật cơ sở dữ liệu đều thực hiện đồng bộ ngay trong một HTTP request, API dễ bị nghẽn cổ chai, timeout hoặc xảy ra lỗi bán vượt quá số lượng vé (**overselling**) khi nhiều người dùng đặt vé cùng lúc.

Mục tiêu của đề tài là xây dựng một **hệ thống đặt vé sự kiện phân tán** theo mô hình xử lý bất đồng bộ qua hàng đợi thông điệp (Message Queue):
- Người dùng có thể xem danh sách sự kiện, số vé còn lại, gửi yêu cầu đặt vé và theo dõi trạng thái xử lý (`Pending` -> `Confirmed` / `Rejected`).
- Tiếp nhận yêu cầu đặt vé nhanh chóng ở tầng API (`Ticket API`), tách rời khâu kiểm tra và xác nhận vé sang tầng xử lý nền (`Booking Worker`) thông qua **RabbitMQ**.
- Đảm bảo tính nhất quán dữ liệu (consistency), không bao giờ trừ âm số vé còn lại và chịu lỗi tốt khi mở rộng nhiều Worker song song.

### 1.2. Yêu cầu chức năng
Hệ thống đáp ứng đầy đủ 8 chức năng chính của đề tài:
1. Tra cứu danh sách sự kiện và số vé còn lại (`GET /events`, `GET /events/{id}`).
2. Gửi yêu cầu đặt vé (`POST /bookings`).
3. Tạo yêu cầu đặt vé với trạng thái khởi tạo `Pending`.
4. Đưa yêu cầu xác nhận vé vào hàng đợi RabbitMQ.
5. Worker kiểm tra số lượng vé còn lại và xác nhận (`Confirmed`) hoặc từ chối (`Rejected`).
6. Cập nhật số vé còn lại của sự kiện khi đặt vé thành công.
7. Tra cứu trạng thái yêu cầu đặt vé (`GET /bookings/{id}`).
8. Tra cứu danh sách vé đã đặt của một người dùng (`GET /users/{userId}/bookings`).

---

## Chương 2. Thiết kế kiến trúc phân tán

### 2.1. Kiến trúc tổng thể
Hệ thống được tách thành các service độc lập đóng gói bằng Docker và giao tiếp qua mạng nội bộ `ticket-net`:

```mermaid
flowchart LR
    C[Client / Web UI<br/>Nginx :8080] -->|REST HTTP| API[Ticket API<br/>Node.js Express :3000]
    API -->|INSERT Pending / SELECT| DB[(PostgreSQL :5432)]
    API -->|Publish booking.create| MQ[[RabbitMQ :5672<br/>booking.requests]]
    MQ -->|Consume prefetch=1| W1[Booking Worker 1]
    MQ -->|Consume prefetch=1| W2[Booking Worker N]
    MQ -.->|Dead-Letter| DLQ[[booking.dlq]]
    W1 -->|BEGIN / FOR UPDATE / COMMIT| DB
    W2 -->|BEGIN / FOR UPDATE / COMMIT| DB
```

### 2.2. Vai trò từng thành phần
1. **Web Client (`web/`)**: Giao diện HTML/CSS/JS chạy trên Nginx (`localhost:8080`), cho phép người dùng xem sự kiện, đặt vé, theo dõi tự động trạng thái xử lý (`polling`) và chạy kiểm thử đồng thời (Burst Test).
2. **Ticket API (`services/ticket-api`)**: Tiếp nhận HTTP REST request, kiểm tra dữ liệu đầu vào, ghi nhận đơn đặt vé trạng thái `Pending` vào PostgreSQL, đẩy message lên RabbitMQ bằng **Publisher Confirms** và trả về `202 Accepted`.
3. **Message Broker (`RabbitMQ 3.13`)**: Lưu trữ bền vững (`durable` exchange & queue, `persistent` message) các yêu cầu đặt vé, điều phối tải cho nhiều Worker và định tuyến message lỗi sang Dead Letter Queue (`booking.dlq`).
4. **Booking Worker (`services/booking-worker`)**: Đọc message từ RabbitMQ (`prefetch = 1`), mô phỏng độ trễ xác minh nghiệp vụ phía sau, mở transaction PostgreSQL để kiểm tra và cập nhật tồn kho vé nguyên tử. Có thể scale ngang nhiều instance (`--scale booking-worker=3`).
5. **Database (`PostgreSQL 16`)**: Lưu trữ tập trung thông tin `users`, `events`, `bookings` cùng các ràng buộc toàn vẹn (`CHECK`, `FOREIGN KEY`) và khóa mức dòng (`SELECT ... FOR UPDATE`).

### 2.3. Luồng xử lý đặt vé bất đồng bộ

```mermaid
sequenceDiagram
    actor User as Client
    participant API as Ticket API
    participant DB as PostgreSQL
    participant MQ as RabbitMQ
    participant Worker as Booking Worker

    User->>API: POST /bookings {eventId, userId, quantity}
    API->>DB: Kiểm tra event & INSERT booking (status='Pending')
    API->>MQ: Publish message (ConfirmChannel)
    MQ-->>API: Broker Ack
    API-->>User: 202 Accepted {bookingId, status: 'Pending'}

    loop Polling trạng thái
        User->>API: GET /bookings/{id}
        API->>DB: SELECT booking
        API-->>User: {status: 'Pending'}
    end

    MQ->>Worker: Deliver message
    Worker->>DB: BEGIN + SELECT booking FOR UPDATE
    Worker->>DB: SELECT event FOR UPDATE
    alt Đủ vé (available >= quantity)
        Worker->>DB: UPDATE available_tickets, status='Confirmed'
    else Không đủ vé
        Worker->>DB: UPDATE status='Rejected', failure_reason
    end
    Worker->>DB: COMMIT
    Worker->>MQ: channel.ack(msg)

    User->>API: GET /bookings/{id}
    API-->>User: {status: 'Confirmed' | 'Rejected'}
```

---

## Chương 3. Thiết kế cơ sở dữ liệu & Giao tiếp

### 3.1. Lược đồ cơ sở dữ liệu (`db/init.sql`)

```mermaid
erDiagram
    USERS ||--o{ BOOKINGS : places
    EVENTS ||--o{ BOOKINGS : receives

    USERS {
        varchar id PK
        varchar name
        varchar email
        timestamptz created_at
    }
    EVENTS {
        serial id PK
        varchar title
        text description
        varchar venue
        timestamptz event_date
        int total_tickets
        int available_tickets
        int price
    }
    BOOKINGS {
        uuid id PK
        int event_id FK
        varchar user_id FK
        int quantity
        varchar status "Pending | Confirmed | Rejected"
        text failure_reason
        varchar processed_by
        timestamptz created_at
        timestamptz processed_at
    }
```

Các ràng buộc quan trọng ở mức CSDL:
- `CHECK (available_tickets >= 0 AND available_tickets <= total_tickets)`: lớp bảo vệ cuối cùng đảm bảo số vé còn lại không bao giờ âm.
- `CHECK (status IN ('Pending', 'Confirmed', 'Rejected'))`: chuẩn hóa 3 trạng thái xử lý của yêu cầu đặt vé.
- Chỉ mục `idx_bookings_user_id (user_id, created_at DESC)` tối ưu truy vấn `GET /users/{userId}/bookings`.

### 3.2. Đặc tả API & Message
Xem chi tiết tại [API_SPEC.md](./API_SPEC.md).

---

## Chương 4. Giải quyết các bài toán cốt lõi trong Hệ phân tán

### 4.1. Xử lý bất đồng bộ & Giảm tải cho API (Load Leveling)
Khi hàng nghìn request gửi tới `POST /bookings`, Ticket API không phải chờ khâu kiểm tra phía sau hoàn tất. Thời gian phản hồi API rất ngắn (chỉ gồm 1 lần insert `Pending` + publish RabbitMQ), hàng đợi đóng vai trò bộ đệm điều hòa lưu lượng cho các Worker xử lý theo tốc độ ổn định (`prefetch = 1`).

### 4.2. Tránh tranh chấp đồng thời (Race Condition / Overselling)
Nếu hai Worker cùng đọc `available_tickets = 1` và cùng trừ đi `1`, hiện tượng *lost update* sẽ khiến 2 người cùng đặt được chiếc vé cuối cùng. Hệ thống giải quyết triệt để bằng **Pessimistic Row-Level Locking** trong PostgreSQL:
- Trong transaction của Worker:
  1. Khóa dòng booking: `SELECT ... FROM bookings WHERE id = $1 FOR UPDATE`.
  2. Khóa dòng sự kiện: `SELECT ... FROM events WHERE id = $1 FOR UPDATE`.
- Các Worker khác cùng xử lý vé của sự kiện đó sẽ tuần tự chờ khóa dòng sự kiện được giải phóng sau khi Worker hiện tại `COMMIT`. Vì vậy, kiểm tra `available_tickets >= quantity` và phép trừ vé là hoàn toàn nguyên tử.
- Khóa mức dòng chỉ khóa **từng sự kiện riêng lẻ**, nên các booking cho sự kiện khác nhau vẫn chạy song song bình thường.

### 4.3. Tính bất biến lặp lại (Idempotency) với At-Least-Once Delivery
RabbitMQ đảm bảo giao hàng ít nhất một lần (*at-least-once*). Nếu Worker xử lý xong nhưng bị ngắt mạng trước khi gửi `ack`, RabbitMQ sẽ gửi lại message đó cho Worker khác.
Để tránh trừ vé hai lần, Worker kiểm tra ngay trong transaction sau khi khóa dòng booking:
```js
if (booking.status !== 'Pending') {
  await client.query('COMMIT');
  return { outcome: 'already_processed', status: booking.status };
}
```
Nhờ vậy, dù cùng một message được nhận 2 hay nhiều lần, trạng thái và số vé chỉ bị thay đổi **duy nhất một lần**.

### 4.4. Chịu lỗi & Dead-Letter Queue (DLQ)
- **Publisher Confirms**: Ticket API sử dụng `createConfirmChannel()` để chắc chắn RabbitMQ đã nhận message trước khi trả `202 Accepted`. Nếu RabbitMQ sập, API cập nhật booking sang `Rejected` kèm lý do và trả `503` thay vì để đơn treo mãi ở `Pending`.
- **Retry & DLQ**: Nếu Worker gặp lỗi tạm thời (mất kết nối DB nhất thời), message được gắn header `x-retry-count` và thử lại tối đa `WORKER_MAX_RETRIES` lần (mặc định 3). Nếu dữ liệu hỏng (JSON lỗi) hoặc quá số lần thử lại, `channel.nack(msg, false, false)` sẽ đẩy message vào `booking.dlq` để quản trị viên kiểm tra mà không làm tắc nghẽn hàng đợi chính.

### 4.5. Mở rộng theo chiều ngang (Horizontal Scaling)
`booking-worker` hoàn toàn stateless (trạng thái nằm ở PostgreSQL và RabbitMQ). Có thể tăng số lượng worker bất cứ lúc nào bằng lệnh:
```bash
docker compose up -d --scale booking-worker=3
```
Trường `processed_by` trong bảng `bookings` lưu hostname của container Worker đã xử lý đơn, giúp minh chứng trực quan cơ chế phân tải round-robin của RabbitMQ giữa các Worker.

---

## Chương 5. Triển khai & Kiểm thử

### 5.1. Công nghệ sử dụng
- **Runtime**: Node.js 22 (Express, `pg`, `amqplib`, `uuid`)
- **Database**: PostgreSQL 16 Alpine
- **Message Broker**: RabbitMQ 3.13 Management Alpine
- **Frontend**: HTML5, CSS3, Vanilla JS + Nginx 1.27 Reverse Proxy
- **Containerization**: Docker & Docker Compose

### 5.2. Kịch bản kiểm thử đã thực hiện
1. **Kiểm thử đơn vị & mô phỏng tranh chấp (`scripts/test-unit.js`)**:
   - Kiểm tra toàn bộ luồng `GET /events` -> `POST /bookings` (`Pending`) -> Worker xác nhận (`Confirmed`) -> trừ vé -> `GET /bookings/{id}` & `GET /users/{userId}/bookings`.
   - Kiểm tra idempotency khi gửi lặp cùng một message vào Worker.
   - Kiểm tra kịch bản đồng thời: gửi 10 request đặt vé vào sự kiện chỉ còn 5 vé -> đúng 5 đơn `Confirmed`, 5 đơn `Rejected`, `available_tickets = 0`.
   - Kiểm tra kịch bản RabbitMQ không khả dụng khi `POST /bookings`.
2. **Kiểm thử tích hợp End-to-End (`scripts/test-e2e.js`)**:
   - Chạy trực tiếp trên stack Docker Compose thật (`PostgreSQL + RabbitMQ + Ticket API + Booking Worker`), tạo sự kiện 5 vé, đặt đơn hợp lệ và bắn 6 request đồng thời tranh 3 vé cuối để xác nhận `3 Confirmed / 3 Rejected / available_tickets = 0`.

---

## Chương 6. Kết luận & Hướng phát triển
Hệ thống đã hoàn thiện đầy đủ kiến trúc và chức năng của Đề tài 03 — Hệ thống đặt vé sự kiện phân tán, giải quyết tốt các vấn đề trọng tâm về xử lý bất đồng bộ, đồng thời (concurrency), idempotency và khả năng mở rộng ngang.

**Hướng mở rộng trong tương lai:**
1. Áp dụng **Transactional Outbox Pattern** (lưu sự kiện cần gửi vào bảng `outbox` trong cùng transaction với `INSERT bookings`) để loại bỏ hoàn toàn khả năng mất đồng bộ giữa DB và RabbitMQ.
2. Bổ sung **Redis** làm lớp cache cho `GET /events` hoặc distributed lock/rate limiting.
3. Tích hợp **OpenTelemetry + Jaeger/Prometheus** để theo dõi phân tán (distributed tracing) xuyên suốt từ API qua RabbitMQ tới Worker.
