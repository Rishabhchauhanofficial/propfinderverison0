import jwt from 'jsonwebtoken';

// Read lazily so that dotenv has loaded before the first call.
const getSecret = () => {
  const secret = process.env.JWT_SECRET;
  if (!secret && process.env.NODE_ENV === 'production') {
    throw new Error('JWT_SECRET must be set in production');
  }
  return secret || 'dev-secret';
};

/** Login token for one device session (see services/sessionService.js). */
export function signToken(userId, sid, days = 30) {
  return jwt.sign({ sub: String(userId), sid: String(sid) }, getSecret(), { expiresIn: `${days}d` });
}

// Returns the decoded payload or throws (TokenExpiredError / JsonWebTokenError).
export function verifyToken(token) {
  return jwt.verify(token, getSecret());
}
