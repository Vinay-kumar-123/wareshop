import path from 'path';
import { fileURLToPath } from 'url';
import mongoose from 'mongoose';
import env from '../config/env.js';
import ProviderAccount, {
  PROVIDER_ACCOUNT_INDEX_SPECS,
  inspectProviderAccountIndexes,
} from '../models/ProviderAccount.js';

const SECONDARY_INDEX_SPECS = [
  { name: 'status_1', keys: { status: 1 }, options: { name: 'status_1' } },
  { name: 'sessionTokenHash_1', keys: { sessionTokenHash: 1 }, options: { name: 'sessionTokenHash_1' } },
];

export async function auditProviderAccountDuplicates(collection, { collectionMissing = false } = {}) {
  if (collectionMissing) {
    return {
      duplicatePhoneGroups: 0,
      duplicateVerifiedEmailGroups: 0,
      duplicateGoogleIdGroups: 0,
      totalAccounts: 0,
      accountsWithoutPhone: 0,
      accountsWithUnverifiedEmail: 0,
      accountsWithoutGoogleId: 0,
    };
  }

  const [dupPhones, dupEmails, dupGoogleIds, legacyStats] = await Promise.all([
    collection
      .aggregate([
        { $match: { phone: { $type: 'string', $gt: '' } } },
        { $group: { _id: '$phone', count: { $sum: 1 } } },
        { $match: { count: { $gt: 1 } } },
        { $count: 'groups' },
      ])
      .toArray(),
    collection
      .aggregate([
        { $match: { emailVerified: true, email: { $type: 'string', $gt: '' } } },
        { $group: { _id: '$email', count: { $sum: 1 } } },
        { $match: { count: { $gt: 1 } } },
        { $count: 'groups' },
      ])
      .toArray(),
    collection
      .aggregate([
        { $match: { googleId: { $type: 'string', $gt: '' } } },
        { $group: { _id: '$googleId', count: { $sum: 1 } } },
        { $match: { count: { $gt: 1 } } },
        { $count: 'groups' },
      ])
      .toArray(),
    Promise.all([
      collection.countDocuments(),
      collection.countDocuments({ $or: [{ phone: null }, { phone: '' }, { phone: { $exists: false } }] }),
      collection.countDocuments({ email: { $type: 'string', $gt: '' }, emailVerified: { $ne: true } }),
      collection.countDocuments({
        $or: [{ googleId: null }, { googleId: '' }, { googleId: { $exists: false } }],
      }),
    ]),
  ]);

  return {
    duplicatePhoneGroups: dupPhones[0]?.groups || 0,
    duplicateVerifiedEmailGroups: dupEmails[0]?.groups || 0,
    duplicateGoogleIdGroups: dupGoogleIds[0]?.groups || 0,
    totalAccounts: legacyStats[0],
    accountsWithoutPhone: legacyStats[1],
    accountsWithUnverifiedEmail: legacyStats[2],
    accountsWithoutGoogleId: legacyStats[3],
  };
}

/**
 * Reconciles `provideraccounts` indexes safely using targeted dropIndex + createIndex calls
 * (never global `syncIndexes()`, so unrelated custom indexes are preserved).
 */
export async function reconcileProviderAccountCollection({
  collection,
  collectionExists = true,
  applyMode = false,
  allowProduction = false,
  isProduction = env.isProduction,
  log = console,
} = {}) {
  const report = await inspectProviderAccountIndexes({ collection, collectionExists });
  const audit = await auditProviderAccountDuplicates(collection, {
    collectionMissing: report.collectionMissing,
  });

  log.log('Account Audit Summary:', JSON.stringify(audit, null, 2));
  log.log(
    'Index Inspection:',
    JSON.stringify(
      {
        ok: report.ok,
        collectionMissing: report.collectionMissing,
        issues: report.issues,
        unexpectedIndexes: report.unexpectedIndexes.map((idx) => idx.name),
      },
      null,
      2
    )
  );

  if (report.unexpectedIndexes.length > 0) {
    log.warn(
      'Notice: Unrelated custom indexes found on provideraccounts (will be preserved):',
      report.unexpectedIndexes.map((idx) => idx.name).join(', ')
    );
  }

  if (report.ok) {
    log.log('All ProviderAccount indexes match the schema. No changes needed.');
    return { exitCode: 0, report, audit, mutated: false };
  }

  if (
    audit.duplicatePhoneGroups > 0 ||
    audit.duplicateVerifiedEmailGroups > 0 ||
    audit.duplicateGoogleIdGroups > 0
  ) {
    log.error(
      'Refusing to reconcile indexes while duplicate non-empty keys exist. Remediate duplicates first.'
    );
    return { exitCode: 2, report, audit, mutated: false };
  }

  if (!applyMode) {
    log.log(
      'Dry-run complete (no database mutations performed). Re-run with "--apply" to drop conflicting indexes and create missing schema indexes.'
    );
    return { exitCode: 0, report, audit, mutated: false };
  }

  if (isProduction && !allowProduction) {
    log.error(
      'Refusing to run --apply in production without explicit "--allow-production" confirmation and a verified backup.'
    );
    return { exitCode: 3, report, audit, mutated: false };
  }

  // 1. Targeted drop ONLY for explicitly flagged conflicting indexes (never drops custom indexes)
  const droppedNames = new Set();
  for (const issue of report.issues) {
    if (
      (issue.action === 'DROP' || issue.action === 'DROP_AND_RECREATE') &&
      issue.current?.name &&
      !droppedNames.has(issue.current.name)
    ) {
      log.log(`Dropping conflicting index: ${issue.current.name}`);
      await collection.dropIndex(issue.current.name);
      droppedNames.add(issue.current.name);
    }
  }

  // 2. Create ONLY missing or replaced schema indexes explicitly
  const currentIndexesAfterDrops = report.collectionMissing
    ? []
    : await collection.indexes();
  const presentNames = new Set(currentIndexesAfterDrops.map((idx) => idx.name));

  for (const spec of PROVIDER_ACCOUNT_INDEX_SPECS) {
    if (!presentNames.has(spec.name)) {
      log.log(`Creating partial unique index: ${spec.name}`);
      await collection.createIndex(spec.keys, spec.options);
    }
  }

  for (const secSpec of SECONDARY_INDEX_SPECS) {
    if (!presentNames.has(secSpec.name)) {
      log.log(`Creating schema index: ${secSpec.name}`);
      await collection.createIndex(secSpec.keys, secSpec.options);
    }
  }

  const after = await inspectProviderAccountIndexes({ collection, collectionExists: true });
  log.log(
    'Post-reconciliation Index Inspection:',
    JSON.stringify(
      {
        ok: after.ok,
        issues: after.issues,
        indexes: after.indexes,
        unexpectedIndexes: after.unexpectedIndexes.map((idx) => idx.name),
      },
      null,
      2
    )
  );
  const postCount = await collection.countDocuments();
  log.log('Post-reconciliation provideraccounts count:', postCount);

  return {
    exitCode: after.ok ? 0 : 1,
    report: after,
    audit,
    mutated: true,
    postCount,
  };
}

async function runCli() {
  const applyMode = process.argv.includes('--apply');
  const allowProduction = process.argv.includes('--allow-production');

  if (!env.mongodbUri) {
    console.error('MONGODB_URI is required.');
    process.exit(1);
  }

  // Strictly disable Mongoose autoIndex / autoCreate so dry-run cannot trigger implicit writes
  mongoose.set('autoIndex', false);
  mongoose.set('autoCreate', false);

  await mongoose.connect(env.mongodbUri, {
    dbName: env.mongodbDbName || undefined,
    serverSelectionTimeoutMS: 5000,
    autoIndex: false,
    autoCreate: false,
  });

  try {
    console.log(`Connected to database: ${mongoose.connection.name}`);
    const db = mongoose.connection.db;
    const colName = ProviderAccount.collection?.collectionName || 'provideraccounts';
    const existingCols = await db.listCollections({ name: colName }, { nameOnly: true }).toArray();
    const collectionExists = existingCols.length > 0;
    const nativeCollection = db.collection(colName);

    const outcome = await reconcileProviderAccountCollection({
      collection: nativeCollection,
      collectionExists,
      applyMode,
      allowProduction,
      isProduction: env.isProduction,
    });

    process.exitCode = outcome.exitCode;
  } finally {
    await mongoose.disconnect();
  }
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  runCli().catch((err) => {
    console.error('Index reconciliation failed:', err.message);
    process.exit(1);
  });
}

export default reconcileProviderAccountCollection;
