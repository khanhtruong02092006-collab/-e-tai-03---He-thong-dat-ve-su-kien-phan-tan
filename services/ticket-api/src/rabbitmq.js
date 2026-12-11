import amqp from 'amqplib';

const RABBITMQ_URL = process.env.RABBITMQ_URL || 'amqp://guest:guest@localhost:5672';
const QUEUE = process.env.RABBITMQ_QUEUE || 'booking_queue';

let channel = null;

export async function connectRabbitMQ(retries = 15) {
  for (let i = 1; i <= retries; i++) {
    try {
      const conn = await amqp.connect(RABBITMQ_URL);
      conn.on('error', (err) => console.error('[ticket-api] RabbitMQ error:', err.message));
      conn.on('close', () => {
        channel = null;
      });
      channel = await conn.createChannel();
      await channel.assertQueue(QUEUE, { durable: true });
      console.log(`[ticket-api] Connected to RabbitMQ (queue: ${QUEUE})`);
      return;
    } catch (err) {
      console.log(`[ticket-api] Waiting for RabbitMQ (${i}/${retries})...`);
      if (i === retries) throw err;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

export async function publishBooking(payload) {
  if (!channel) {
    await connectRabbitMQ(3);
  }
  const buffer = Buffer.from(JSON.stringify(payload));
  channel.sendToQueue(QUEUE, buffer, { persistent: true });
}
