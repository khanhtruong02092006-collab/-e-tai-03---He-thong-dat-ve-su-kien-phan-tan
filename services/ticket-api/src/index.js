import { config } from './config.js';
import { createDb } from './db.js';
import { createRabbitMQClient } from './rabbitmq.js';
import { createApp } from './app.js';

async function bootstrap() {
  const db = createDb(config.databaseUrl);
  const mq = createRabbitMQClient({
    url: config.rabbitmqUrl,
    exchange: config.rabbitmqExchange,
    queue: config.rabbitmqQueue,
    routingKey: config.rabbitmqRoutingKey,
    dlq: config.rabbitmqDlq,
  });

  // Đợi DB sẵn sàng
  for (let attempt = 1; attempt <= 15; attempt++) {
    try {
      await db.ping();
      console.log('[ticket-api][db] Connected to PostgreSQL');
      break;
    } catch (err) {
      console.warn(`[ticket-api][db] Attempt ${attempt}/15 failed: ${err.message}`);
      if (attempt === 15) throw err;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }

  // Kết nối RabbitMQ và khai báo topology
  await mq.connect();

  const app = createApp({ db, mq });
  const server = app.listen(config.port, () => {
    console.log(`[ticket-api] Listening on http://0.0.0.0:${config.port}`);
  });

  const shutdown = async (signal) => {
    console.log(`[ticket-api] Received ${signal}, shutting down gracefully...`);
    server.close(async () => {
      await mq.close();
      await db.close();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

bootstrap().catch((err) => {
  console.error('[ticket-api] Fatal startup error:', err);
  process.exit(1);
});
