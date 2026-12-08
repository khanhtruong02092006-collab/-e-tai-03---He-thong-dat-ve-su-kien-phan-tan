import os from 'os';

export const config = {
  workerId: process.env.WORKER_ID || os.hostname(),
  databaseUrl:
    process.env.DATABASE_URL ||
    'postgresql://ticket_user:ticket_pass@localhost:5432/ticket_db',
  rabbitmqUrl: process.env.RABBITMQ_URL || 'amqp://guest:guest@localhost:5672',
  rabbitmqExchange: process.env.RABBITMQ_EXCHANGE || 'booking.exchange',
  rabbitmqQueue: process.env.RABBITMQ_QUEUE || 'booking.requests',
  rabbitmqRoutingKey: process.env.RABBITMQ_ROUTING_KEY || 'booking.create',
  rabbitmqDlq: process.env.RABBITMQ_DLQ || 'booking.dlq',
  prefetch: Number(process.env.WORKER_PREFETCH || 1),
  simulatedDelayMs: Number(process.env.WORKER_SIMULATED_DELAY_MS ?? 800),
  maxRetries: Number(process.env.WORKER_MAX_RETRIES || 3),
};
