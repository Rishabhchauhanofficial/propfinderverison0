import { Router } from 'express';
import requireAuth from '../middleware/auth.js';
import { authLimiter } from '../middleware/rateLimit.js';
import * as auth from '../controllers/authController.js';

const router = Router();

// Which sign-in methods the login page can show (Google, email code, phone code).
router.get('/config', auth.config);

// Email + password
router.post('/register', authLimiter, auth.register);
router.post('/login', authLimiter, auth.login);
router.post('/forgot-password', authLimiter, auth.forgotPassword);
router.post('/reset-password', authLimiter, auth.resetPassword);

// Continue with Google
router.post('/google', authLimiter, auth.google);

// Email one-time code
router.post('/email-otp/request', authLimiter, auth.emailOtpRequest);
router.post('/email-otp/verify', authLimiter, auth.emailOtpVerify);

// Phone one-time code: Firebase (real SMS) or test mode outside production
router.post('/phone/firebase', authLimiter, auth.firebasePhone);
router.post('/otp/request', authLimiter, auth.otpRequest);
router.post('/otp/verify', authLimiter, auth.otpVerify);

// Account and devices
router.get('/me', requireAuth, auth.me);
router.patch('/me', requireAuth, auth.updateProfile);
router.post('/change-password', requireAuth, authLimiter, auth.changePassword);
router.post('/logout', requireAuth, auth.logout);
router.post('/logout-all', requireAuth, auth.logoutAll);
router.get('/sessions', requireAuth, auth.sessions);
router.delete('/sessions/:id', requireAuth, auth.endOneSession);

export default router;
