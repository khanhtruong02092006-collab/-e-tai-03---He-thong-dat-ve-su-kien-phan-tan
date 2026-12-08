import amqp from 'amqplib';
import { config } from './config.js';

export function createRabbitMQClient(options = {}) {
  const url = options.url || config.rabbitmqUrl;
  const exchange = options.exchange || config.rabbitmqExchange;
  const queue = options.queue || config.rabbitmqQueue;
  const routingKey = options.routingKey || config.rabbitmqRoutingKey;
  const dlq = options.dlq || config.rabbitmqDlq;
  const dlx = `${exchange}.dlx`;

  let connection = null;
  let channel = null;
  let connecting = null;
  let closedIntentionally = false;

  async function setupTopology(ch) {
    await ch.assertExchange(dlx, 'direct', { durable: true });
    await ch.assertQueue(dlq, { durable: true });
    await ch.bindQueue(dlq, dlx, 'dlq');

    await ch.assertExchange(exchange, 'direct', { durable: true });
    await ch.assertQueue(queue, {
      durable: true,
      arguments: {
        'x-dead-letter-exchange': dlx,
        'x-dead-letter-routing-key': 'dlq',
      },
    });
    await ch.bindQueue(queue, exchange, routingKey);
  }

  async function connectWithRetry(maxAttempts = 15, delayMs = 2000) {
    if (channel) return channel;
    if (connecting) return connecting;

    connecting = (async () => {
      let lastError;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
          connection = await amqp.connect(url);
          connection.on('error', (err) => {
            console.error('[ticket-api][mq] Connection error:', err.message);
          });
          connection.on('close', () => {
            channel = null;
            connection = null;
            if (!closedIntentionally) {
              console.warn('[ticket-api][mq] Connection closed. Will reconnect on next demand.');
              setTimeout(() => {
                connectWithRetry(5, 2000).catch(() => {});
              }, 2000);
            }
          });

          channel = await connection.createConfirmChannel();
          await setupTopology(channel);
          console.log(`[ticket-api][mq] Connected to RabbitMQ (queue: ${queue})`);
          return channel;
        } catch (err) {
          lastError = err;
          console.warn(
            `[ticket-api][mq] Attempt ${attempt}/${maxAttempts} failed: ${err.message}`
          );
          if (attempt < maxAttempts) {
            await new Promise((r) => setTimeout(r, delayMs));
          }
        }
      }
      throw lastError;
    })();

    try {
      return await connecting;
    } finally {
      connecting = null;
    }
  }

  async function publishBookingRequest(payload) {
    const ch = await connectWithRetry(3, 500);
    const body = Buffer.from(JSON.stringify(payload));

    return new Promise((resolve, reject) => {
      ch.publish(
        exchange,
        routingKey,
        body,
        {
          persistent: true,
          contentType: 'application/json',
          messageId: payload.bookingId,
          timestamp: Date.now(),
        },
        (err) => {
          if (err) return reject(err);
          resolve(true);
        }
      );
    });
  }

  function isConnected() {
    return Boolean(connection && channel);
  }

  async function close() {
    closedIntentionally = true;
    try {
      if (channel) await channel.close();
      if (connection) await connection.close();
    } catch {
      // ignore close errors during shutdown
    } finally {
      channel = null;
      connection = null;
    }
  }

  return {
    connect: connectWithRetry,
    publishBookingRequest,
    isConnected,
    close,
  };
}
