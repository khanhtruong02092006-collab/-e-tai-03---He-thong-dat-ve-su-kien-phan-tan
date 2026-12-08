-- Khởi tạo CSDL cho Hệ thống đặt vé sự kiện phân tán (Đề tài 03)

CREATE TABLE IF NOT EXISTS users (
    id VARCHAR(64) PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    email VARCHAR(255),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS events (
    id SERIAL PRIMARY KEY,
    title VARCHAR(255) NOT NULL,
    description TEXT,
    venue VARCHAR(255) NOT NULL,
    event_date TIMESTAMPTZ NOT NULL,
    total_tickets INTEGER NOT NULL CHECK (total_tickets >= 0),
    available_tickets INTEGER NOT NULL CHECK (available_tickets >= 0 AND available_tickets <= total_tickets),
    price INTEGER NOT NULL DEFAULT 0 CHECK (price >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS bookings (
    id UUID PRIMARY KEY,
    event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    status VARCHAR(32) NOT NULL CHECK (status IN ('Pending', 'Confirmed', 'Rejected')) DEFAULT 'Pending',
    failure_reason TEXT,
    processed_by VARCHAR(128),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    processed_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_bookings_user_id ON bookings(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bookings_event_id ON bookings(event_id);
CREATE INDEX IF NOT EXISTS idx_bookings_status ON bookings(status);

-- Dữ liệu mẫu người dùng
INSERT INTO users (id, name, email) VALUES
    ('user-1', 'Nguyễn Văn An', 'an.nguyen@example.com'),
    ('user-2', 'Trần Thị Bình', 'binh.tran@example.com'),
    ('user-3', 'Lê Hoàng Cường', 'cuong.le@example.com')
ON CONFLICT (id) DO NOTHING;

-- Dữ liệu mẫu sự kiện
INSERT INTO events (id, title, description, venue, event_date, total_tickets, available_tickets, price) VALUES
    (1, 'Concert Đêm Nhạc Thanh Xuân 2026', 'Đêm nhạc quy tụ các nghệ sĩ trẻ hàng đầu với sân khấu 360 độ.', 'Sân vận động Mỹ Đình, Hà Nội', '2026-12-20 19:30:00+07', 100, 100, 500000),
    (2, 'Hội thảo Hệ thống Phân tán & Cloud Native', 'Chia sẻ kiến trúc microservices, message broker và xử lý đồng thời quy mô lớn.', 'Trung tâm Hội nghị Quốc gia, Hà Nội', '2026-12-28 08:30:00+07', 50, 50, 150000),
    (3, 'Tech Expo & AI Summit Vietnam', 'Triển lãm công nghệ AI, Robotics và Cloud Computing thường niên.', 'SECC Quận 7, TP.HCM', '2027-01-10 09:00:00+07', 30, 30, 250000),
    (4, 'Workshop Lập trình Rust & WebAssembly (Limited)', 'Sự kiện giới hạn chỗ ngồi để dễ kiểm thử kịch bản tranh chấp vé (race condition).', 'ĐHBK Hà Nội - Tòa B1', '2026-12-15 14:00:00+07', 5, 5, 100000)
ON CONFLICT (id) DO NOTHING;

SELECT setval('events_id_seq', COALESCE((SELECT MAX(id) FROM events), 1), true);
