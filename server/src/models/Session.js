import mongoose from 'mongoose';

/*
 * One signed-in device. The login token carries this session's id (sid); the auth middleware only
 * accepts a token whose session is still open, so logging out really ends it on the server.
 * Closed and expired sessions are removed by the TTL index.
 */
export const SESSION_DAYS = 30;
export const LOGIN_METHODS = ['password', 'register', 'reset', 'google', 'email-otp', 'phone-otp'];

const sessionSchema = new mongoose.Schema(
  {
    sid: { type: String, required: true, unique: true },
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    method: { type: String, enum: LOGIN_METHODS, required: true },
    device: { type: String, default: '', maxlength: 160 }, // "Chrome on Windows"
    ip: { type: String, default: '' },
    lastSeenAt: { type: Date, default: Date.now },
    revokedAt: { type: Date, default: null },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true }
);

sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export default mongoose.model('Session', sessionSchema);
