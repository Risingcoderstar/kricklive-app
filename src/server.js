const http = require('http');
const config = require('./config');
const { prisma, seedDatabase } = require('./prisma');
const { createPubSub } = require('./pubsub');
const { createWsHub } = require('./wsHub');
const { createSimulator } = require('./simulator');
const { createApp } = require('./app');

async function startServer() {
  await seedDatabase(prisma, {
    adminEmail: config.adminEmail,
    adminPassword: config.adminPassword,
  });

  const pubsub = await createPubSub(config.redisUrl, config.instanceId);
  const server = http.createServer();
  const wsHub = createWsHub({ server, prisma, pubsub });
  const simulator = createSimulator({
    prisma,
    wsHub,
    intervalMs: config.simulatorIntervalMs,
  });

  const app = createApp({ prisma, config, wsHub, simulator });
  server.on('request', app);

  server.listen(config.port, () => {
    console.log(
      `Krikbuzz Live backend listening on http://localhost:${config.port} (pubsub=${pubsub.mode})`
    );
    if (!config.disableSimulator) {
      simulator.start();
    }
  });

  const shutdown = async () => {
    simulator.stop();
    wsHub.close();
    await pubsub.close();
    await prisma.$disconnect();
    server.close(() => process.exit(0));
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
