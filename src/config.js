require('dotenv').config();

module.exports = {
  port: parseInt(process.env.PORT || '4000', 10),
  jwtSecret: process.env.JWT_SECRET || 'krikbuzz-live-dev-secret-change-in-prod',
  databaseUrl: process.env.DATABASE_URL || '',
  redisUrl: process.env.REDIS_URL || '',
  instanceId: process.env.INSTANCE_ID || `inst-${process.pid}`,
  simulatorIntervalMs: parseInt(process.env.SIMULATOR_INTERVAL_MS || '2500', 10),
  disableSimulator: process.env.DISABLE_SIMULATOR === 'true',
  geminiApiKey: process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '',
  groqApiKey: process.env.GROQ_API_KEY || '',
  openrouterApiKey: process.env.OPENROUTER_API_KEY || '',
  llmModel: process.env.LLM_MODEL || '',
  adminEmail: process.env.ADMIN_EMAIL || 'admin@krikbuzz.live',
  adminPassword: process.env.ADMIN_PASSWORD || 'admin123',
};
