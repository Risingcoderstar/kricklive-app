const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcryptjs');

const prisma = new PrismaClient();

/**
 * Seed default admin user and always-live demo match if missing.
 */
async function seedDatabase(db = prisma, options = {}) {
  const adminEmail = (options.adminEmail || 'admin@krikbuzz.live').toLowerCase();
  const adminPassword = options.adminPassword || 'admin123';

  const existingAdmin = await db.user.findUnique({ where: { email: adminEmail } });
  if (!existingAdmin) {
    const passwordHash = bcrypt.hashSync(adminPassword, 10);
    await db.user.create({
      data: {
        email: adminEmail,
        passwordHash,
        name: 'Match Admin',
        role: 'admin',
      },
    });
  }

  const existingDemo = await db.match.findUnique({ where: { id: 'demo' } });
  if (!existingDemo) {
    await db.match.create({
      data: {
        id: 'demo',
        title: 'India vs Australia — T20 Clash',
        teamA: 'India',
        teamB: 'Australia',
        teamAShort: 'IND',
        teamBShort: 'AUS',
        oversLimit: 10,
        status: 'live',
        currentInnings: 1,
      },
    });
  }
}

module.exports = { prisma, seedDatabase };
