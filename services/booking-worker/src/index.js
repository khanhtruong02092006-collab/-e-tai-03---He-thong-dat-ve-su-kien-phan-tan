import amqp from 'amqplib';
import { config } from './config.js';
import { createDb } from './db.js';
import { processBookingMessage } from './processor.js';

async function setupTopology(ch) {
  const dlx = `${config.rabbitmqExchange}.dlx`;

  await ch.assertExchange(dlx, 'direct', { durable: true });
  await ch.assertQueue(config.rabbitmqDlq, { durable: true });
  await ch.bindQueue(config.rabbitmqDlq, dlx, 'dlq');

  await ch.assertExchange(config.rabbitmqExchange, 'direct', { durable: true });
  await ch.assertQueue(config.rabbitmqQueue, {
    durable: true,
    arguments: {
      'x-dead-letter-exchange': dlx,
      'x-dead-letter-routing-key': 'dlq',
    },
  });
  await ch.bindQueue(
    config.rabbitmqQueue,
    config.rabbitmqExchange,
    config.rabbitmqRoutingKey
  );
}

async function startWorker() {
  const db = createDb(config.databaseUrl);

  // Đợi PostgreSQL sẵn sàng
  for (let attempt = 1; attempt <= 15; attempt++) {
    try {
      await db.ping();
      console.log(`[booking-worker:${config.workerId}][db] Connected to PostgreSQL`);
      break;
    } catch (err) {
      console.warn(
        `[booking-worker:${config.workerId}][db] Attempt ${attempt}/15 failed: ${err.message}`
      );
      if (attempt === 15) throw err;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }

  let connection = null;
  let channel = null;
  let shuttingDown = false;

  async function connectAndConsume() {
    for (let attempt = 1; attempt <= 20; attempt++) {
      try {
        connection = await amqp.connect(config.rabbitmqUrl);
        connection.on('error', (err) => {
          console.error(
            `[booking-worker:${config.workerId}][mq] Connection error:`,
            err.message
          );
        });
        connection.on('close', () => {
          if (!shuttingDown) {
            console.warn(
              `[booking-worker:${config.workerId}][mq] Connection closed. Reconnecting...`
            );
            setTimeout(() => {
              connectAndConsume().catch((err) => {
                console.error('[booking-worker] Reconnect failed:', err);
                process.exit(1);
              });
            }, 3000);
          }
        });

        channel = await connection.createChannel();
        await setupTopology(channel);
        await channel.prefetch(config.prefetch);

        console.log(
          `[booking-worker:${config.workerId}] Listening on queue "${config.rabbitmqQueue}" (prefetch=${config.prefetch}, delay=${config.simulatedDelayMs}ms)`
        );

        await channel.consume(config.rabbitmqQueue, async (msg) => {
          if (!msg) return;

          let payload;
          try {
            payload = JSON.parse(msg.content.toString('utf8'));
          } catch (parseErr) {
            console.error(
              `[booking-worker:${config.workerId}] Invalid JSON, routing to DLQ:`,
              parseErr.message
            );
            channel.nack(msg, false, false);
            return;
          }

          try {
            const result = await processBookingMessage(payload, {
              db,
              workerId: config.workerId,
              simulatedDelayMs: config.simulatedDelayMs,
            });
            console.log(
              `[booking-worker:${config.workerId}] Processed booking=${payload.bookingId}:`,
              JSON.stringify(result)
            );
            channel.ack(msg);
          } catch (err) {
            if (err.message.startsWith('INVALID_PAYLOAD')) {
              console.error(
                `[booking-worker:${config.workerId}] Invalid payload, routing to DLQ:`,
                err.message
              );
              channel.nack(msg, false, false);
              return;
            }

            const headers = msg.properties.headers || {};
            const retryCount = Number(headers['x-retry-count'] || 0);

            if (retryCount < config.maxRetries) {
              const nextRetry = retryCount + 1;
              console.warn(
                `[booking-worker:${config.workerId}] Transient error on booking=${payload.bookingId} (retry ${nextRetry}/${config.maxRetries}): ${err.message}`
              );
              await new Promise((r) => setTimeout(r, 500 * nextRetry));
              channel.publish(
                config.rabbitmqExchange,
                config.rabbitmqRoutingKey,
                msg.content,
                {
                  ...msg.properties,
                  persistent: true,
                  headers: {
                    ...headers,
                    'x-retry-count': nextRetry,
                  },
                }
              );
              channel.ack(msg);
            } else {
              console.error(
                `[booking-worker:${config.workerId}] Max retries reached for booking=${payload.bookingId}, sending to DLQ:`,
                err.message
              );
              channel.nack(msg, false, false);
            }
          }
        });

        return;
      } catch (err) {
        console.warn(
          `[booking-worker:${config.workerId}][mq] Attempt ${attempt}/20 failed: ${err.message}`
        );
        if (attempt === 20) throw err;
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
  }

  await connectAndConsume();

  const shutdown = async (signal) => {
    shuttingDown = true;
    console.log(`[booking-worker:${config.workerId}] Received ${signal}, shutting down...`);
    try {
      if (channel) await channel.close();
      if (connection) await connection.close();
      await db.close();
    } catch {
      // ignore close errors
    }
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

startWorker().catch((err) => {
  console.error('[booking-worker] Fatal error:', err);
  process.exit(1);
});
