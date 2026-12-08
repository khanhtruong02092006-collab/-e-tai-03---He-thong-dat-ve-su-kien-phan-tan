export const config = {
  port: Number(process.env.PORT || 3000),
  databaseUrl:
    process.env.DATABASE_URL ||
    'postgresql://ticket_user:ticket_pass@localhost:5432/ticket_db',
  rabbitmqUrl: process.env.RABBITMQ_URL || 'amqp://guest:guest@localhost:5672',
  rabbitmqExchange: process.env.RABBITMQ_EXCHANGE || 'booking.exchange',
  rabbitmqQueue: process.env.RABBITMQ_QUEUE || 'booking.requests',
  rabbitmqRoutingKey: process.env.RABBITMQ_ROUTING_KEY || 'booking.create',
  rabbitmqDlq: process.env.RABBITMQ_DLQ || 'booking.dlq',
};
