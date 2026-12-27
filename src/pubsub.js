const { EventEmitter } = require('events');

/**
 * Pub/Sub abstraction supporting Redis (G1 horizontal scaling across instances)
 * with an automatic in-memory EventEmitter fallback when REDIS_URL is not set.
 */
async function createPubSub(redisUrl, instanceId) {
  const localBus = new EventEmitter();
  localBus.setMaxListeners(100);

  if (!redisUrl) {
    return {
      mode: 'memory',
      async publish(channel, payload) {
        localBus.emit(channel, payload);
      },
      async subscribe(channel, handler) {
        localBus.on(channel, handler);
        return () => localBus.off(channel, handler);
      },
      async close() {
        localBus.removeAllListeners();
      },
    };
  }

  const { createClient } = require('redis');
  const pubClient = createClient({ url: redisUrl });
  const subClient = createClient({ url: redisUrl });

  pubClient.on('error', (err) => console.error('[Redis Pub Error]', err.message));
  subClient.on('error', (err) => console.error('[Redis Sub Error]', err.message));

  await Promise.all([pubClient.connect(), subClient.connect()]);

  return {
    mode: 'redis',
    async publish(channel, payload) {
      await pubClient.publish(channel, JSON.stringify({ instanceId, payload }));
    },
    async subscribe(channel, handler) {
      await subClient.subscribe(channel, (raw) => {
        try {
          const parsed = JSON.parse(raw);
          handler(parsed.payload);
        } catch {
          // ignore malformed messages
        }
      });
      return () => subClient.unsubscribe(channel);
    },
    async close() {
      await Promise.all([pubClient.quit(), subClient.quit()]);
    },
  };
}

module.exports = { createPubSub };
