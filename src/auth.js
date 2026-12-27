const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

function signToken(user, secret) {
  return jwt.sign(
    { sub: user.id, email: user.email, name: user.name, role: user.role },
    secret,
    { expiresIn: '7d' }
  );
}

function verifyAuthHeader(authHeader, secret) {
  if (!authHeader || typeof authHeader !== 'string') return null;
  const parts = authHeader.split(' ');
  if (parts.length !== 2 || parts[0].toLowerCase() !== 'bearer') return null;
  try {
    const decoded = jwt.verify(parts[1], secret);
    return {
      id: decoded.sub,
      email: decoded.email,
      name: decoded.name,
      role: decoded.role,
    };
  } catch {
    return null;
  }
}

function createAuthHandlers(prisma, secret) {
  async function requireAuth(req, res, next) {
    const claims = verifyAuthHeader(req.headers.authorization, secret);
    if (!claims) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    try {
      const user = await prisma.user.findUnique({
        where: { id: claims.id },
        select: { id: true, email: true, name: true, role: true },
      });
      if (!user) {
        return res.status(401).json({ error: 'User not found' });
      }
      req.user = user;
      next();
    } catch (err) {
      next(err);
    }
  }

  async function optionalAuth(req, res, next) {
    const claims = verifyAuthHeader(req.headers.authorization, secret);
    if (claims) {
      try {
        const user = await prisma.user.findUnique({
          where: { id: claims.id },
          select: { id: true, email: true, name: true, role: true },
        });
        if (user) req.user = user;
      } catch {
        // ignore optional auth lookup errors
      }
    }
    next();
  }

  function requireAdmin(req, res, next) {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Admin role required' });
    }
    next();
  }

  async function signupUser({ email, password, name }) {
    if (!email || typeof email !== 'string' || !email.includes('@')) {
      return { status: 400, error: 'Valid email is required' };
    }
    if (!password || typeof password !== 'string' || password.length < 6) {
      return { status: 400, error: 'Password must be at least 6 characters' };
    }
    if (!name || typeof name !== 'string' || !name.trim()) {
      return { status: 400, error: 'Name is required' };
    }

    const normalizedEmail = email.trim().toLowerCase();
    const existing = await prisma.user.findUnique({ where: { email: normalizedEmail } });
    if (existing) {
      return { status: 409, error: 'Email already registered' };
    }

    const passwordHash = bcrypt.hashSync(password, 10);
    const created = await prisma.user.create({
      data: {
        email: normalizedEmail,
        passwordHash,
        name: name.trim(),
        role: 'fan', // Server always enforces fan role on public signup
      },
      select: { id: true, email: true, name: true, role: true },
    });

    const token = signToken(created, secret);
    return { status: 201, data: { token, user: created } };
  }

  async function loginUser({ email, password }) {
    if (!email || !password) {
      return { status: 400, error: 'Email and password are required' };
    }
    const normalizedEmail = String(email).trim().toLowerCase();
    const row = await prisma.user.findUnique({ where: { email: normalizedEmail } });
    if (!row || !bcrypt.compareSync(String(password), row.passwordHash)) {
      return { status: 401, error: 'Invalid email or password' };
    }
    const user = { id: row.id, email: row.email, name: row.name, role: row.role };
    const token = signToken(user, secret);
    return { status: 200, data: { token, user } };
  }

  return { requireAuth, optionalAuth, requireAdmin, signupUser, loginUser };
}

module.exports = { signToken, verifyAuthHeader, createAuthHandlers };
