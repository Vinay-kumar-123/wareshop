/**
 * WARERENT — Isolated ProviderAccount Index Inspection & Reconciliation Unit Tests
 *
 * Verifies index inspection, custom-named conflicting index detection, missing-collection
 * dry-run safety (zero writes/mutations), targeted reconciliation preserving unrelated custom
 * indexes, duplicate-key blocking, and production --allow-production enforcement.
 * Runs completely offline without touching any database or .env file.
 */

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/wareshop_index_unit_test';
process.env.MONGODB_DB_NAME = 'wareshop_index_unit_test';
process.env.OTP_HMAC_SECRET = 'test-hmac-secret-wareshop-2026-key-32bytes';

import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import mongoose from 'mongoose';

// Block any accidental real MongoDB connection
mongoose.connect = async () => {
  throw new Error('Blocked real MongoDB connection in isolated index unit test');
};

const { inspectProviderAccountIndexes } = await import('./src/models/ProviderAccount.js');
const { reconcileProviderAccountCollection } = await import(
  './src/scripts/reconcileProviderAccountIndexes.js'
);

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}\n        -> ${err.message}`);
  }
}

function createFakeCollection({
  initialIndexes = [],
  duplicates = { phone: 0, email: 0, googleId: 0 },
  totalAccounts = 0,
} = {}) {
  const indexes = initialIndexes.map((idx) => structuredClone(idx));
  const mutations = [];

  return {
    collectionName: 'provideraccounts',
    mutations,
    getIndexes() {
      return indexes;
    },
    async indexes() {
      return indexes.map((idx) => structuredClone(idx));
    },
    async dropIndex(name) {
      mutations.push({ op: 'dropIndex', name });
      const idx = indexes.findIndex((item) => item.name === name);
      if (idx === -1) {
        const err = new Error(`index not found with name [${name}]`);
        err.code = 27;
        throw err;
      }
      indexes.splice(idx, 1);
      return { ok: 1 };
    },
    async createIndex(keys, options = {}) {
      mutations.push({ op: 'createIndex', keys, options });
      const idxName = options.name || Object.entries(keys).map(([k, v]) => `${k}_${v}`).join('_');
      indexes.push({ v: 2, key: keys, name: idxName, ...options });
      return idxName;
    },
    async countDocuments() {
      return totalAccounts;
    },
    aggregate(pipeline) {
      return {
        async toArray() {
          const matchExpr = JSON.stringify(pipeline?.[0]?.$match || {});
          if (matchExpr.includes('"phone"') && duplicates.phone > 0) {
            return [{ groups: duplicates.phone }];
          }
          if (matchExpr.includes('"email"') && duplicates.email > 0) {
            return [{ groups: duplicates.email }];
          }
          if (matchExpr.includes('"googleId"') && duplicates.googleId > 0) {
            return [{ groups: duplicates.googleId }];
          }
          return [];
        },
      };
    },
  };
}

const VALID_INDEXES = [
  { v: 2, key: { _id: 1 }, name: '_id_' },
  {
    v: 2,
    key: { phone: 1 },
    name: 'phone_1',
    unique: true,
    partialFilterExpression: { phone: { $type: 'string', $gt: '' } },
  },
  {
    v: 2,
    key: { email: 1 },
    name: 'email_1',
    unique: true,
    partialFilterExpression: { emailVerified: true },
  },
  {
    v: 2,
    key: { googleId: 1 },
    name: 'googleId_1',
    unique: true,
    partialFilterExpression: { googleId: { $type: 'string', $gt: '' } },
  },
  { v: 2, key: { status: 1 }, name: 'status_1' },
  { v: 2, key: { sessionTokenHash: 1 }, name: 'sessionTokenHash_1' },
];

const silentLog = { log: () => {}, warn: () => {}, error: () => {} };

console.log('\n================================================================');
console.log(' WARERENT — PROVIDER INDEX INSPECTION & RECONCILIATION TESTS');
console.log('================================================================\n');

await test('E.1 Valid schema indexes pass inspection cleanly', async () => {
  const col = createFakeCollection({ initialIndexes: VALID_INDEXES, totalAccounts: 12 });
  const report = await inspectProviderAccountIndexes({ collection: col, collectionExists: true });
  assert(report.ok === true, 'Expected ok: true');
  assert(report.issues.length === 0, 'Expected zero issues');
  assert(report.unexpectedIndexes.length === 0, 'Expected zero unexpected indexes');
});

await test('E.2 Legacy non-partial phone_1 and custom-named conflicting indexes are detected by key pattern', async () => {
  const col = createFakeCollection({
    initialIndexes: [
      { v: 2, key: { _id: 1 }, name: '_id_' },
      { v: 2, key: { phone: 1 }, name: 'phone_1', unique: true },
      { v: 2, key: { email: 1 }, name: 'legacy_unique_email_idx', unique: true },
      { v: 2, key: { googleId: 1 }, name: 'custom_google_sparse', unique: true, sparse: true },
      { v: 2, key: { createdAt: -1 }, name: 'custom_reporting_createdAt_desc' },
    ],
    totalAccounts: 4,
  });

  const report = await inspectProviderAccountIndexes({ collection: col, collectionExists: true });
  assert(report.ok === false, 'Expected ok: false');

  const issueNames = new Set(report.issues.map((i) => i.index));
  assert(issueNames.has('phone_1'), 'Expected legacy phone_1 issue');
  assert(issueNames.has('legacy_unique_email_idx'), 'Expected custom-named email index issue');
  assert(issueNames.has('custom_google_sparse'), 'Expected custom-named sparse googleId index issue');
  assert(issueNames.has('email_1'), 'Expected missing canonical email_1 creation issue');
  assert(issueNames.has('googleId_1'), 'Expected missing canonical googleId_1 creation issue');
  assert(
    report.unexpectedIndexes.length === 1 &&
      report.unexpectedIndexes[0].name === 'custom_reporting_createdAt_desc',
    'Expected unrelated custom index to be surfaced in unexpectedIndexes'
  );
});

await test('E.3 Missing collection triggers zero queries/writes in dry-run and flags missing indexes cleanly', async () => {
  const col = createFakeCollection({ initialIndexes: [] });
  col.indexes = async () => {
    throw new Error('indexes() must not be called when collectionExists is false');
  };

  const outcome = await reconcileProviderAccountCollection({
    collection: col,
    collectionExists: false,
    applyMode: false,
    log: silentLog,
  });

  assert(outcome.exitCode === 0, `Expected exitCode 0 in dry-run, got ${outcome.exitCode}`);
  assert(outcome.mutated === false, 'Dry-run must not mutate');
  assert(outcome.report.collectionMissing === true, 'Expected collectionMissing: true');
  assert(col.mutations.length === 0, 'Dry-run must record zero mutations');
});

await test('E.4 Duplicate non-empty keys block --apply reconciliation with exitCode 2 and zero mutations', async () => {
  const col = createFakeCollection({
    initialIndexes: [
      { v: 2, key: { _id: 1 }, name: '_id_' },
      { v: 2, key: { phone: 1 }, name: 'phone_1', unique: true },
    ],
    duplicates: { phone: 1, email: 0, googleId: 0 },
    totalAccounts: 5,
  });

  const outcome = await reconcileProviderAccountCollection({
    collection: col,
    collectionExists: true,
    applyMode: true,
    allowProduction: true,
    isProduction: false,
    log: silentLog,
  });

  assert(outcome.exitCode === 2, `Expected exitCode 2 on duplicates, got ${outcome.exitCode}`);
  assert(col.mutations.length === 0, 'Must perform zero mutations when duplicates exist');
});

await test('E.5 Production --apply without --allow-production refuses with exitCode 3 and zero mutations', async () => {
  const col = createFakeCollection({
    initialIndexes: [
      { v: 2, key: { _id: 1 }, name: '_id_' },
      { v: 2, key: { phone: 1 }, name: 'phone_1', unique: true },
    ],
  });

  const outcome = await reconcileProviderAccountCollection({
    collection: col,
    collectionExists: true,
    applyMode: true,
    allowProduction: false,
    isProduction: true,
    log: silentLog,
  });

  assert(outcome.exitCode === 3, `Expected exitCode 3 in production without flag, got ${outcome.exitCode}`);
  assert(col.mutations.length === 0, 'Production guard must perform zero mutations');
});

await test('E.6 Targeted --apply drops ONLY conflicting indexes, recreates partial schema indexes, and preserves custom indexes', async () => {
  const col = createFakeCollection({
    initialIndexes: [
      { v: 2, key: { _id: 1 }, name: '_id_' },
      { v: 2, key: { phone: 1 }, name: 'phone_1', unique: true },
      { v: 2, key: { email: 1 }, name: 'legacy_unique_email_idx', unique: true },
      { v: 2, key: { googleId: 1 }, name: 'custom_google_sparse', unique: true, sparse: true },
      { v: 2, key: { createdAt: -1 }, name: 'custom_reporting_createdAt_desc' },
    ],
    totalAccounts: 10,
  });

  const outcome = await reconcileProviderAccountCollection({
    collection: col,
    collectionExists: true,
    applyMode: true,
    allowProduction: false,
    isProduction: false,
    log: silentLog,
  });

  assert(outcome.exitCode === 0, `Expected exitCode 0 after targeted reconciliation, got ${outcome.exitCode}`);
  assert(outcome.mutated === true, 'Expected mutated: true');
  assert(outcome.report.ok === true, 'Expected post-reconciliation report.ok === true');

  const finalNames = new Set(col.getIndexes().map((idx) => idx.name));
  assert(finalNames.has('custom_reporting_createdAt_desc'), 'Unrelated custom index MUST be preserved');
  assert(!finalNames.has('legacy_unique_email_idx'), 'Conflicting custom email index must be dropped');
  assert(!finalNames.has('custom_google_sparse'), 'Conflicting custom googleId index must be dropped');
  assert(finalNames.has('phone_1') && finalNames.has('email_1') && finalNames.has('googleId_1'), 'Canonical schema indexes must exist');
  assert(
    outcome.report.unexpectedIndexes.length === 1 &&
      outcome.report.unexpectedIndexes[0].name === 'custom_reporting_createdAt_desc',
    'Expected preserved custom index still surfaced as unexpectedIndexes notice'
  );
});

await test('E.7 Static safety audit: reconcile script enforces autoIndex:false, autoCreate:false, and avoids dotenv/config & syncIndexes()', async () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const scriptSrc = fs.readFileSync(
    path.join(__dirname, 'src', 'scripts', 'reconcileProviderAccountIndexes.js'),
    'utf8'
  );
  assert(!scriptSrc.includes("dotenv/config"), 'Script must not bypass env.js with import dotenv/config');
  assert(!scriptSrc.includes('.syncIndexes('), 'Script must not call destructive Model.syncIndexes()');
  assert(scriptSrc.includes('autoIndex: false') && scriptSrc.includes('autoCreate: false'), 'Script must enforce autoIndex: false and autoCreate: false');
});

console.log('\n================================================================');
console.log(` SUMMARY: ${passed} passed, ${failed} failed (Total: ${passed + failed})`);
console.log('================================================================\n');

if (failed > 0) {
  process.exit(1);
}
