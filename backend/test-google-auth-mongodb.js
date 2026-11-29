import fs from 'fs';
import path from 'path';
import http from 'http';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import { OAuth2Client } from 'google-auth-library';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load ONLY .env.test (if present) and NEVER fall back to backend/.env
process.env.NODE_ENV = 'test';
const testEnvPath = path.resolve(__dirname, '.env.test');
if (fs.existsSync(testEnvPath)) {
  dotenv.config({ path: testEnvPath });
}

function sha256(val) {
  return crypto.createHash('sha256').update(String(val || '').trim()).digest('hex');
}

function getBackendDotEnvMongoUriHash() {
  const appEnvPath = path.resolve(__dirname, '.env');
  if (!fs.existsSync(appEnvPath)) return null;
  try {
    const parsed = dotenv.parse(fs.readFileSync(appEnvPath, 'utf8'));
    return parsed.MONGODB_URI ? sha256(parsed.MONGODB_URI) : null;
  } catch {
    return null;
  }
}

function validateIsolatedTestMongoConfig() {
  const testUri = String(process.env.TEST_MONGODB_URI || '').trim();
  if (!testUri) {
    return {
      ok: false,
      reason:
        'TEST_MONGODB_URI is not configured. Set TEST_MONGODB_URI in backend/.env.test (or explicit test environment) pointing to a dedicated disposable MongoDB instance. Fallback to backend/.env MONGODB_URI is disabled.',
    };
  }

  if (!/^mongodb(?:\+srv)?:\/\//i.test(testUri)) {
    return { ok: false, reason: 'TEST_MONGODB_URI must use mongodb:// or mongodb+srv:// scheme.' };
  }

  const appUriHash = getBackendDotEnvMongoUriHash();
  if (appUriHash && sha256(testUri) === appUriHash) {
    return {
      ok: false,
      reason:
        'Refusing to run destructive MongoDB integration tests: TEST_MONGODB_URI matches backend/.env MONGODB_URI.',
    };
  }

  const uriDbMatch = testUri.match(/^mongodb(?:\+srv)?:\/\/[^/]+\/([^?]+)/i);
  const uriDbName = uriDbMatch ? decodeURIComponent(uriDbMatch[1]).trim().toLowerCase() : '';
  if (uriDbName && (/prod/i.test(uriDbName) || uriDbName === 'wareshop_dev' || uriDbName === 'wareshop')) {
    return {
      ok: false,
      reason: `Refusing to run destructive tests: TEST_MONGODB_URI references protected database "${uriDbName}".`,
    };
  }

  const isLocalhostUri = /^mongodb:\/\/(?:[^/@]+@)?(?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/|$)/i.test(
    testUri
  );
  if (!isLocalhostUri && process.env.WARESHOP_TEST_MONGO_APPROVED !== 'true') {
    return {
      ok: false,
      reason:
        'Refusing to connect to non-localhost TEST_MONGODB_URI without explicit WARESHOP_TEST_MONGO_APPROVED=true confirmation.',
    };
  }

  return { ok: true, testUri };
}

const isolationCheck = validateIsolatedTestMongoConfig();
if (!isolationCheck.ok) {
  console.error(`\nBLOCKED: ${isolationCheck.reason}\n`);
  process.exit(2);
}

// Prevent env.js from loading backend/.env when importing app.js
const ISOLATED_DB_NAME = `ws_gtest_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
if (!/^ws_gtest_[a-z0-9_]+$/i.test(ISOLATED_DB_NAME)) {
  console.error('BLOCKED: Invalid disposable test database name.');
  process.exit(2);
}

process.env.MONGODB_URI = isolationCheck.testUri;
process.env.MONGODB_DB_NAME = ISOLATED_DB_NAME;
process.env.OTP_HMAC_SECRET = process.env.OTP_HMAC_SECRET || 'test-only-mongo-google-hmac-secret-32chars';
process.env.RESEND_API_KEY = process.env.RESEND_API_KEY || 're_test_mongo_mocked_key';
process.env.RESEND_FROM_EMAIL = process.env.RESEND_FROM_EMAIL || 'WARERENT Test <no-reply@test.wareshop.invalid>';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'test-admin@example.invalid';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'Test#AdminOnly2026!';
process.env.CORS_ORIGIN = process.env.CORS_ORIGIN || 'http://localhost:5173';
process.env.STORAGE_PROVIDER = 'local';

const { default: app } = await import('./src/app.js');
const { default: ProviderAccount, inspectProviderAccountIndexes } = await import(
  './src/models/ProviderAccount.js'
);
const { default: GoogleAuthNonce } = await import('./src/models/GoogleAuthNonce.js');
const { default: googleAuthService } = await import('./src/services/googleAuthService.js');

const TEST_GOOGLE_CLIENT_ID = '999888777666-testclient123.apps.googleusercontent.com';
const SAMPLE_JWT = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.sig';

let server;
let baseUrl;
let passed = 0;
let failed = 0;
let createdTempDbName = null;

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}: ${err.message}`);
  }
}

async function httpRequest(path, { method = 'GET', headers = {}, body = undefined } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      Origin: 'http://localhost:5173',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, headers: res.headers, body: json };
}

async function issueNonce(suite) {
  const res = await httpRequest('/api/v1/provider-auth/google/nonce', {
    method: 'POST',
    headers: { 'x-wareshop-test-suite': suite },
    body: {},
  });
  assert(res.status === 200 && res.body?.data?.nonce && res.body?.data?.attemptToken, 'Failed to issue nonce');
  return res.body.data;
}

async function run() {
  const savedClientId = process.env.GOOGLE_CLIENT_ID;
  const savedVerifyDelegate = googleAuthService._verifyWithOAuthClient;
  const realFetch = globalThis.fetch;
  const originalGetCerts = OAuth2Client.prototype.getFederatedSignonCertsAsync;

  process.env.GOOGLE_CLIENT_ID = TEST_GOOGLE_CLIENT_ID;

  await mongoose.connect(isolationCheck.testUri, {
    dbName: ISOLATED_DB_NAME,
    serverSelectionTimeoutMS: 5000,
  });
  createdTempDbName = mongoose.connection.name;
  if (createdTempDbName !== ISOLATED_DB_NAME || !/^ws_gtest_[a-z0-9_]+$/i.test(createdTempDbName)) {
    await mongoose.disconnect();
    throw new Error(`Connected to unexpected database "${createdTempDbName}". Aborting without executing tests.`);
  }

  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  baseUrl = `http://127.0.0.1:${addr.port}`;

  // Fail-closed external HTTP firewall: allow only local ephemeral server
  globalThis.fetch = async (input, init) => {
    const urlStr = String(input);
    if (urlStr.startsWith(`${baseUrl}/`) || urlStr === baseUrl) {
      return realFetch(input, init);
    }
    throw new Error(`Blocked unexpected external HTTP call in MongoDB test suite: ${urlStr}`);
  };
  OAuth2Client.prototype.getFederatedSignonCertsAsync = async () => ({ certs: {}, format: 'PEM' });

  console.log(`\nRunning isolated MongoDB Google Auth integration tests on DB: ${ISOLATED_DB_NAME}\n`);

  try {
    // Ensure fresh partial indexes
    await ProviderAccount.syncIndexes();
    await GoogleAuthNonce.syncIndexes();

    await test('1. Legacy non-partial phone_1 index is detected by inspectProviderAccountIndexes and causes E11000 before reconciliation', async () => {
      // Simulate legacy non-partial phone_1 index
      await ProviderAccount.collection.dropIndex('phone_1');
      await ProviderAccount.collection.createIndex({ phone: 1 }, { unique: true, name: 'phone_1' });

      const reportBefore = await inspectProviderAccountIndexes();
      assert(!reportBefore.ok && reportBefore.issues.some((i) => i.index === 'phone_1'), 'Expected phone_1 mismatch to be detected');

      // First Google user without phone succeeds
      const n1 = await issueNonce('legacy-idx-1');
      googleAuthService._verifyWithOAuthClient = async () => ({
        iss: 'https://accounts.google.com',
        aud: TEST_GOOGLE_CLIENT_ID,
        sub: 'sub-legacy-1',
        email: 'legacy1@gmail.com',
        email_verified: true,
        name: 'Legacy One',
        nonce: n1.nonce,
        exp: Math.floor(Date.now() / 1000) + 3600,
      });
      const r1 = await httpRequest('/api/v1/provider-auth/google', {
        method: 'POST',
        headers: { 'x-wareshop-test-suite': 'legacy-idx-1' },
        body: { idToken: SAMPLE_JWT, nonce: n1.nonce, attemptToken: n1.attemptToken },
      });
      assert(r1.status === 201, `Expected 201 for first user, got ${r1.status}`);

      // Second Google user without phone hits legacy phone_1: null -> safely returns 503 DB_INDEX_CONFLICT instead of misleading 409 Account Conflict
      const n2 = await issueNonce('legacy-idx-2');
      googleAuthService._verifyWithOAuthClient = async () => ({
        iss: 'https://accounts.google.com',
        aud: TEST_GOOGLE_CLIENT_ID,
        sub: 'sub-legacy-2',
        email: 'legacy2@gmail.com',
        email_verified: true,
        name: 'Legacy Two',
        nonce: n2.nonce,
        exp: Math.floor(Date.now() / 1000) + 3600,
      });
      const r2 = await httpRequest('/api/v1/provider-auth/google', {
        method: 'POST',
        headers: { 'x-wareshop-test-suite': 'legacy-idx-2' },
        body: { idToken: SAMPLE_JWT, nonce: n2.nonce, attemptToken: n2.attemptToken },
      });
      assert(
        r2.status === 503 && r2.body?.code === 'GOOGLE_AUTH_TEMPORARILY_UNAVAILABLE',
        `Expected 503 GOOGLE_AUTH_TEMPORARILY_UNAVAILABLE on legacy index, got ${r2.status} ${JSON.stringify(r2.body)}`
      );

      // Reconcile index
      await ProviderAccount.collection.dropIndex('phone_1');
      await ProviderAccount.syncIndexes();
      const reportAfter = await inspectProviderAccountIndexes();
      assert(reportAfter.ok, 'Expected inspectProviderAccountIndexes to pass after reconciliation');

      // Now second Google user without phone succeeds!
      const n3 = await issueNonce('legacy-idx-3');
      googleAuthService._verifyWithOAuthClient = async () => ({
        iss: 'https://accounts.google.com',
        aud: TEST_GOOGLE_CLIENT_ID,
        sub: 'sub-legacy-2',
        email: 'legacy2@gmail.com',
        email_verified: true,
        name: 'Legacy Two',
        nonce: n3.nonce,
        exp: Math.floor(Date.now() / 1000) + 3600,
      });
      const r3 = await httpRequest('/api/v1/provider-auth/google', {
        method: 'POST',
        headers: { 'x-wareshop-test-suite': 'legacy-idx-3' },
        body: { idToken: SAMPLE_JWT, nonce: n3.nonce, attemptToken: n3.attemptToken },
      });
      assert(r3.status === 201, `Expected 201 after index reconciliation, got ${r3.status}`);
    });

    await test('2. Returning Google provider resolves to exact same account without duplicates', async () => {
      const n = await issueNonce('returning-google');
      googleAuthService._verifyWithOAuthClient = async () => ({
        iss: 'https://accounts.google.com',
        aud: TEST_GOOGLE_CLIENT_ID,
        sub: 'sub-legacy-1',
        email: 'legacy1@gmail.com',
        email_verified: true,
        name: 'Legacy One',
        nonce: n.nonce,
        exp: Math.floor(Date.now() / 1000) + 3600,
      });
      const res = await httpRequest('/api/v1/provider-auth/google', {
        method: 'POST',
        headers: { 'x-wareshop-test-suite': 'returning-google' },
        body: { idToken: SAMPLE_JWT, nonce: n.nonce, attemptToken: n.attemptToken },
      });
      assert(res.status === 200 && res.body?.data?.isNewAccount === false, 'Expected 200 returning user');
      assert((await ProviderAccount.countDocuments({ googleId: 'sub-legacy-1' })) === 1, 'No duplicate allowed');
    });

    await test('3. Concurrent Google sign-in requests for the same new user resolve idempotently without E11000 or duplicates', async () => {
      const [nA, nB] = await Promise.all([issueNonce('conc-a'), issueNonce('conc-b')]);
      googleAuthService._verifyWithOAuthClient = async ({ idToken }) => {
        const nonce = idToken.endsWith('A') ? nA.nonce : nB.nonce;
        return {
          iss: 'https://accounts.google.com',
          aud: TEST_GOOGLE_CLIENT_ID,
          sub: 'sub-concurrent-user',
          email: 'concurrent@gmail.com',
          email_verified: true,
          name: 'Concurrent User',
          nonce,
          exp: Math.floor(Date.now() / 1000) + 3600,
        };
      };

      const [resA, resB] = await Promise.all([
        httpRequest('/api/v1/provider-auth/google', {
          method: 'POST',
          headers: { 'x-wareshop-test-suite': 'conc-a' },
          body: { idToken: `${SAMPLE_JWT}A`, nonce: nA.nonce, attemptToken: nA.attemptToken },
        }),
        httpRequest('/api/v1/provider-auth/google', {
          method: 'POST',
          headers: { 'x-wareshop-test-suite': 'conc-b' },
          body: { idToken: `${SAMPLE_JWT}B`, nonce: nB.nonce, attemptToken: nB.attemptToken },
        }),
      ]);

      const statuses = [resA.status, resB.status].sort();
      assert(
        (statuses[0] === 200 && statuses[1] === 201) || (statuses[0] === 200 && statuses[1] === 200),
        `Expected concurrent requests to succeed cleanly (200/201), got ${statuses.join(',')}`
      );
      const count = await ProviderAccount.countDocuments({ googleId: 'sub-concurrent-user' });
      assert(count === 1, `Expected exactly 1 account after concurrent requests, got ${count}`);
    });

    await test('4. Existing Email-OTP account links Google sub atomically; conflicting sub is rejected with 409', async () => {
      const existing = await ProviderAccount.create({
        email: 'otp.user@gmail.com',
        emailVerified: true,
        emailVerifiedAt: new Date(),
        phone: '9876500001',
        phoneVerified: false,
        authProvider: 'EMAIL_OTP',
        name: 'OTP User',
        status: 'ACTIVE',
      });

      const n1 = await issueNonce('link-otp-1');
      googleAuthService._verifyWithOAuthClient = async () => ({
        iss: 'https://accounts.google.com',
        aud: TEST_GOOGLE_CLIENT_ID,
        sub: 'sub-otp-linked',
        email: 'otp.user@gmail.com',
        email_verified: true,
        name: 'Google Name',
        nonce: n1.nonce,
        exp: Math.floor(Date.now() / 1000) + 3600,
      });
      const linkRes = await httpRequest('/api/v1/provider-auth/google', {
        method: 'POST',
        headers: { 'x-wareshop-test-suite': 'link-otp-1' },
        body: { idToken: SAMPLE_JWT, nonce: n1.nonce, attemptToken: n1.attemptToken },
      });
      assert(
        linkRes.status === 200 &&
          linkRes.body?.data?.id === String(existing._id) &&
          linkRes.body?.data?.accountLinked === true &&
          linkRes.body?.data?.authProvider === 'BOTH' &&
          linkRes.body?.data?.phoneVerified === false,
        `Unexpected link response: ${JSON.stringify(linkRes.body)}`
      );

      // Conflicting sub for same email
      const n2 = await issueNonce('link-otp-conflict');
      googleAuthService._verifyWithOAuthClient = async () => ({
        iss: 'https://accounts.google.com',
        aud: TEST_GOOGLE_CLIENT_ID,
        sub: 'sub-impostor',
        email: 'otp.user@gmail.com',
        email_verified: true,
        name: 'Impostor',
        nonce: n2.nonce,
        exp: Math.floor(Date.now() / 1000) + 3600,
      });
      const conflictRes = await httpRequest('/api/v1/provider-auth/google', {
        method: 'POST',
        headers: { 'x-wareshop-test-suite': 'link-otp-conflict' },
        body: { idToken: SAMPLE_JWT, nonce: n2.nonce, attemptToken: n2.attemptToken },
      });
      assert(
        conflictRes.status === 409 && conflictRes.body?.code === 'GOOGLE_EMAIL_LINKED_TO_OTHER',
        `Expected 409 GOOGLE_EMAIL_LINKED_TO_OTHER, got ${conflictRes.status} ${JSON.stringify(conflictRes.body)}`
      );

      // Non-authoritative external-domain email must NOT auto-link to Email-OTP account
      const extOtp = await ProviderAccount.create({
        email: 'owner@externaldomain.example',
        emailVerified: true,
        emailVerifiedAt: new Date(),
        authProvider: 'EMAIL_OTP',
        status: 'ACTIVE',
      });
      const n3 = await issueNonce('link-nonauth-deny');
      googleAuthService._verifyWithOAuthClient = async () => ({
        iss: 'https://accounts.google.com',
        aud: TEST_GOOGLE_CLIENT_ID,
        sub: 'sub-external-nonauth',
        email: 'owner@externaldomain.example',
        email_verified: true,
        name: 'External NonAuth',
        nonce: n3.nonce,
        exp: Math.floor(Date.now() / 1000) + 3600,
      });
      const denyRes = await httpRequest('/api/v1/provider-auth/google', {
        method: 'POST',
        headers: { 'x-wareshop-test-suite': 'link-nonauth-deny' },
        body: { idToken: SAMPLE_JWT, nonce: n3.nonce, attemptToken: n3.attemptToken },
      });
      assert(
        denyRes.status === 409 && denyRes.body?.code === 'GOOGLE_EMAIL_LINK_REQUIRES_OTP' && !denyRes.body?.data?.token,
        `Expected 409 GOOGLE_EMAIL_LINK_REQUIRES_OTP, got ${denyRes.status} ${JSON.stringify(denyRes.body)}`
      );
      const extFresh = await ProviderAccount.findById(extOtp._id).lean();
      assert(!extFresh.googleId && extFresh.authProvider === 'EMAIL_OTP', 'Non-authoritative link attempt must not modify Email-OTP account');

      // Matching Workspace hd links authoritatively
      const n4 = await issueNonce('link-hd-allow');
      googleAuthService._verifyWithOAuthClient = async () => ({
        iss: 'https://accounts.google.com',
        aud: TEST_GOOGLE_CLIENT_ID,
        sub: 'sub-external-hd',
        email: 'owner@externaldomain.example',
        email_verified: true,
        hd: 'externaldomain.example',
        name: 'Workspace Owner',
        nonce: n4.nonce,
        exp: Math.floor(Date.now() / 1000) + 3600,
      });
      const hdRes = await httpRequest('/api/v1/provider-auth/google', {
        method: 'POST',
        headers: { 'x-wareshop-test-suite': 'link-hd-allow' },
        body: { idToken: SAMPLE_JWT, nonce: n4.nonce, attemptToken: n4.attemptToken },
      });
      assert(
        hdRes.status === 200 && hdRes.body?.data?.id === String(extOtp._id) && hdRes.body?.data?.authProvider === 'BOTH',
        `Expected Workspace hd link 200, got ${hdRes.status}`
      );
    });

    await test('5. Phone conflict returns 409 PHONE_CONFLICT without creating duplicate account', async () => {
      const n = await issueNonce('phone-conflict');
      googleAuthService._verifyWithOAuthClient = async () => ({
        iss: 'https://accounts.google.com',
        aud: TEST_GOOGLE_CLIENT_ID,
        sub: 'sub-phone-conflict',
        email: 'phoneconflict@gmail.com',
        email_verified: true,
        name: 'Phone Conflict',
        nonce: n.nonce,
        exp: Math.floor(Date.now() / 1000) + 3600,
      });
      const res = await httpRequest('/api/v1/provider-auth/google', {
        method: 'POST',
        headers: { 'x-wareshop-test-suite': 'phone-conflict' },
        body: { idToken: SAMPLE_JWT, nonce: n.nonce, attemptToken: n.attemptToken, phone: '9876500001' },
      });
      assert(
        res.status === 409 && res.body?.code === 'PHONE_CONFLICT',
        `Expected 409 PHONE_CONFLICT, got ${res.status} ${JSON.stringify(res.body)}`
      );
      assert((await ProviderAccount.countDocuments({ googleId: 'sub-phone-conflict' })) === 0, 'Must not create account on phone conflict');
    });

    await test('6. Legacy unverified-email account is NOT hijacked by Google sign-in', async () => {
      const legacyUnverified = await ProviderAccount.create({
        email: 'target.owner@gmail.com',
        emailVerified: false,
        phone: '9876500002',
        phoneVerified: true,
        name: 'Unverified Email Holder',
        status: 'ACTIVE',
      });

      const n = await issueNonce('unverified-legacy');
      googleAuthService._verifyWithOAuthClient = async () => ({
        iss: 'https://accounts.google.com',
        aud: TEST_GOOGLE_CLIENT_ID,
        sub: 'sub-real-owner',
        email: 'target.owner@gmail.com',
        email_verified: true,
        name: 'Real Owner',
        nonce: n.nonce,
        exp: Math.floor(Date.now() / 1000) + 3600,
      });
      const res = await httpRequest('/api/v1/provider-auth/google', {
        method: 'POST',
        headers: { 'x-wareshop-test-suite': 'unverified-legacy' },
        body: { idToken: SAMPLE_JWT, nonce: n.nonce, attemptToken: n.attemptToken },
      });
      assert(
        res.status === 201 && res.body?.data?.id !== String(legacyUnverified._id),
        'Must create separate verified account instead of linking to unverified email record'
      );
    });

    await test('7. Suspended Google provider preserves SUSPENDED status and returns 403 PROVIDER_SUSPENDED on protected mutations', async () => {
      const suspendedAcc = await ProviderAccount.create({
        email: 'suspended.google@gmail.com',
        emailVerified: true,
        emailVerifiedAt: new Date(),
        googleId: 'sub-suspended-google',
        authProvider: 'GOOGLE',
        status: 'SUSPENDED',
        suspensionReason: 'Policy hold',
      });

      const n = await issueNonce('suspended-google-login');
      googleAuthService._verifyWithOAuthClient = async () => ({
        iss: 'https://accounts.google.com',
        aud: TEST_GOOGLE_CLIENT_ID,
        sub: 'sub-suspended-google',
        email: 'suspended.google@gmail.com',
        email_verified: true,
        name: 'Suspended User',
        nonce: n.nonce,
        exp: Math.floor(Date.now() / 1000) + 3600,
      });

      const loginRes = await httpRequest('/api/v1/provider-auth/google', {
        method: 'POST',
        headers: { 'x-wareshop-test-suite': 'suspended-google-login' },
        body: { idToken: SAMPLE_JWT, nonce: n.nonce, attemptToken: n.attemptToken },
      });
      assert(
        loginRes.status === 200 &&
          loginRes.body?.data?.id === String(suspendedAcc._id) &&
          loginRes.body?.data?.status === 'SUSPENDED',
        `Expected 200 with SUSPENDED status, got ${loginRes.status} ${JSON.stringify(loginRes.body)}`
      );

      const token = loginRes.body?.data?.token;
      const profilePutRes = await httpRequest('/api/v1/provider-auth/profile', {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}` },
        body: { name: 'Bypass Attempt' },
      });
      assert(
        profilePutRes.status === 403 && profilePutRes.body?.code === 'PROVIDER_SUSPENDED',
        `Expected 403 PROVIDER_SUSPENDED on suspended mutation, got ${profilePutRes.status} ${JSON.stringify(profilePutRes.body)}`
      );
    });
  } finally {
    googleAuthService._verifyWithOAuthClient = savedVerifyDelegate;
    OAuth2Client.prototype.getFederatedSignonCertsAsync = originalGetCerts;
    globalThis.fetch = realFetch;
    if (savedClientId !== undefined) process.env.GOOGLE_CLIENT_ID = savedClientId;
    else delete process.env.GOOGLE_CLIENT_ID;

    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (
      createdTempDbName &&
      createdTempDbName === ISOLATED_DB_NAME &&
      /^ws_gtest_[a-z0-9_]+$/i.test(createdTempDbName) &&
      mongoose.connection.readyState === 1 &&
      mongoose.connection.name === createdTempDbName
    ) {
      await mongoose.connection.dropDatabase();
      console.log(`Cleaned up temporary test database: ${createdTempDbName}`);
    } else if (createdTempDbName) {
      console.warn(`Skipped dropDatabase: active DB did not match created temporary DB "${ISOLATED_DB_NAME}".`);
    }
    await mongoose.disconnect();
  }

  console.log(`\nSUMMARY: ${passed} passed, ${failed} failed (Total: ${passed + failed})\n`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error('Test runner fatal error:', err);
  process.exit(1);
});
