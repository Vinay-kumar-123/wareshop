import express from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import env from '../config/env.js';
import { requireAdmin, requireRole } from '../middleware/auth.js';
import adminAuthController from '../controllers/adminAuthController.js';
import adminProviderController from '../controllers/adminProviderController.js';

const router = express.Router();

const requireOperationalRead = requireRole('ADMIN', 'OPERATIONS_MANAGER', 'SUPPORT_AGENT');
const requireOperationalWrite = requireRole('ADMIN', 'OPERATIONS_MANAGER');
const requireAuditAccess = requireRole('ADMIN');

function requestRateLimitKey(req) {
  const suite = env.isTest
    ? req.get('x-wareshop-test-suite') || req.get('x-konnevia-test-suite')
    : null;
  if (suite && /^[a-z0-9-]{1,64}$/i.test(suite)) return `test:${suite}`;
  return ipKeyGenerator(req.ip);
}

// Strict rate limiter for owner login (10 attempts per 15 mins)
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyGenerator: requestRateLimitKey,
  message: {
    success: false,
    message: 'Too many login attempts. Please try again after 15 minutes.',
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Authentication routes
router.post('/auth/login', loginLimiter, adminAuthController.login);
router.post('/auth/logout', requireAdmin, adminAuthController.logout);
router.get('/auth/me', requireAdmin, adminAuthController.getMe);

// Dashboard stats
router.get('/dashboard', requireAdmin, requireOperationalRead, adminProviderController.getDashboardStats);

// Partner applications management
router.get('/applications', requireAdmin, requireOperationalRead, adminProviderController.getApplications);
router.get('/applications/:id', requireAdmin, requireOperationalRead, adminProviderController.getApplicationById);
router.post('/applications/:id/approve', requireAdmin, requireOperationalWrite, adminProviderController.approveApplication);
router.post('/applications/:id/reject', requireAdmin, requireOperationalWrite, adminProviderController.rejectApplication);

// Provider listings management & lifecycle actions
router.get('/providers', requireAdmin, requireOperationalRead, adminProviderController.getProviders);
router.get('/providers/:id', requireAdmin, requireOperationalRead, adminProviderController.getProviderById);
router.put('/providers/:id', requireAdmin, requireOperationalWrite, adminProviderController.updateProvider);
router.post('/providers/:id/publish', requireAdmin, requireOperationalWrite, adminProviderController.publishProvider);
router.post('/providers/:id/unpublish', requireAdmin, requireOperationalWrite, adminProviderController.unpublishProvider);
router.post('/providers/:id/suspend', requireAdmin, requireOperationalWrite, adminProviderController.suspendProvider);
router.post('/providers/:id/reactivate', requireAdmin, requireOperationalWrite, adminProviderController.reactivateProvider);

// Provider accounts management
router.get('/provider-accounts', requireAdmin, requireOperationalWrite, adminProviderController.getProviderAccounts);

// Activity Logs
router.get('/activity-logs', requireAdmin, requireAuditAccess, adminProviderController.getActivityLogs);

export default router;
