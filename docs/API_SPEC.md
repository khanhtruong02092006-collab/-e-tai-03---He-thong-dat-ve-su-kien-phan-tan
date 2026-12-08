# Đặc tả API & Message Contract — Hệ thống đặt vé sự kiện phân tán

Base URL (Ticket API): `http://localhost:3000` (hoặc `http://localhost:8080/api` qua Nginx Web UI).

---

## 1. Danh sách REST API

### 1.1. `GET /events` — Tra cứu danh sách sự kiện và số vé còn lại
- **Response `200 OK`**:
```json
{
  "total": 4,
  "events": [
    {
      "id": 1,
      "title": "Concert Đêm Nhạc Thanh Xuân 2026",
      "description": "Đêm nhạc quy tụ các nghệ sĩ trẻ hàng đầu...",
      "venue": "Sân vận động Mỹ Đình, Hà Nội",
      "event_date": "2026-12-20T12:30:00.000Z",
      "total_tickets": 100,
      "available_tickets": 98,
      "price": 500000,
      "created_at": "2026-12-06T15:00:00.000Z",
      "updated_at": "2026-12-06T15:05:00.000Z"
    }
  ]
}
```

### 1.2. `GET /events/{id}` — Tra cứu chi tiết một sự kiện
- **Path parameter**: `id` (số nguyên dương).
- **Response `200 OK`**: Đối tượng sự kiện như trên.
- **Response `400 Bad Request`**: `{ "error": "eventId phải là số nguyên dương." }`
- **Response `404 Not Found`**: `{ "error": "Không tìm thấy sự kiện với id=999." }`

### 1.3. `POST /bookings` — Gửi yêu cầu đặt vé
Tạo bản ghi booking với trạng thái `Pending` trong PostgreSQL và đưa message vào RabbitMQ để Booking Worker xử lý bất đồng bộ.
- **Request Body**:
```json
{
  "eventId": 1,
  "userId": "user-1",
  "quantity": 2
}
```
*(Tùy chọn thêm `userName`, `userEmail` nếu tạo người dùng mới tự động.)*
- **Response `202 Accepted`**:
```json
{
  "message": "Yêu cầu đặt vé đã được tạo với trạng thái Pending và đưa vào hàng đợi xử lý.",
  "booking": {
    "id": "b62f5a9a-1d77-4f88-96a0-6e9a01f74b21",
    "event_id": 1,
    "user_id": "user-1",
    "quantity": 2,
    "status": "Pending",
    "failure_reason": null,
    "processed_by": null,
    "created_at": "2026-12-06T15:10:00.000Z",
    "processed_at": null,
    "updated_at": "2026-12-06T15:10:00.000Z",
    "event_title": "Concert Đêm Nhạc Thanh Xuân 2026"
  }
}
```
- **Response `400 / 404 / 503`**: Thiếu tham số hợp lệ, sự kiện không tồn tại, hoặc RabbitMQ tạm thời không khả dụng.

### 1.4. `GET /bookings/{id}` — Tra cứu trạng thái yêu cầu đặt vé
- **Path parameter**: `id` (UUID v4 của booking).
- **Response `200 OK`**:
```json
{
  "id": "b62f5a9a-1d77-4f88-96a0-6e9a01f74b21",
  "event_id": 1,
  "event_title": "Concert Đêm Nhạc Thanh Xuân 2026",
  "event_venue": "Sân vận động Mỹ Đình, Hà Nội",
  "event_date": "2026-12-20T12:30:00.000Z",
  "user_id": "user-1",
  "user_name": "Nguyễn Văn An",
  "quantity": 2,
  "status": "Confirmed",
  "failure_reason": null,
  "processed_by": "e7f4a21c9b11",
  "created_at": "2026-12-06T15:10:00.000Z",
  "processed_at": "2026-12-06T15:10:00.850Z",
  "updated_at": "2026-12-06T15:10:00.850Z"
}
```
Các giá trị `status`: `Pending` | `Confirmed` | `Rejected`.

### 1.5. `GET /users/{userId}/bookings` — Tra cứu danh sách vé của một người dùng
- **Path parameter**: `userId` (chuỗi tối đa 64 ký tự, VD: `user-1`).
- **Response `200 OK`**:
```json
{
  "userId": "user-1",
  "total": 1,
  "bookings": [
    {
      "id": "b62f5a9a-1d77-4f88-96a0-6e9a01f74b21",
      "event_id": 1,
      "event_title": "Concert Đêm Nhạc Thanh Xuân 2026",
      "event_venue": "Sân vận động Mỹ Đình, Hà Nội",
      "event_date": "2026-12-20T12:30:00.000Z",
      "price": 500000,
      "user_id": "user-1",
      "quantity": 2,
      "status": "Confirmed",
      "failure_reason": null,
      "processed_by": "e7f4a21c9b11",
      "created_at": "2026-12-06T15:10:00.000Z",
      "processed_at": "2026-12-06T15:10:00.850Z",
      "updated_at": "2026-12-06T15:10:00.850Z"
    }
  ]
}
```

### 1.6. API bổ sung hỗ trợ vận hành & kiểm thử
- `GET /health`: Kiểm tra kết nối PostgreSQL & RabbitMQ.
- `POST /events`: Tạo nhanh sự kiện mới để demo/test.

---

## 2. Cấu trúc RabbitMQ Topology & Message

- **Exchange chính**: `booking.exchange` (type: `direct`, `durable: true`)
- **Queue chính**: `booking.requests` (`durable: true`, `x-dead-letter-exchange: booking.exchange.dlx`, `x-dead-letter-routing-key: dlq`)
- **Routing key**: `booking.create`
- **Dead Letter Exchange / Queue**: `booking.exchange.dlx` -> `booking.dlq` (`durable: true`)

**Payload JSON đưa vào `booking.requests`**:
```json
{
  "bookingId": "b62f5a9a-1d77-4f88-96a0-6e9a01f74b21",
  "eventId": 1,
  "userId": "user-1",
  "quantity": 2,
  "createdAt": "2026-12-06T15:10:00.000Z"
}
```
