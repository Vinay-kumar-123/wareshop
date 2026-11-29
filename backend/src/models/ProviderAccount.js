import mongoose from 'mongoose';
import crypto from 'crypto';

const providerAccountSchema = new mongoose.Schema(
  {
    // Business mobile number (10-digit Indian mobile). Optional at registration so Email OTP
    // accounts can exist before a phone is provided; never populated with an email address.
    phone: {
      type: String,
      trim: true,
      match: [/^[6-9]\d{9}$/, 'Must be a valid 10-digit Indian mobile number'],
      default: undefined,
    },
    phoneVerified: {
      type: Boolean,
      default: false,
    },
    phoneVerifiedAt: {
      type: Date,
      default: null,
    },
    name: {
      type: String,
      trim: true,
      maxlength: 100,
      default: '',
    },
    email: {
      type: String,
      trim: true,
      lowercase: true,
      maxlength: 254,
      default: '',
    },
    emailVerified: {
      type: Boolean,
      default: false,
    },
    emailVerifiedAt: {
      type: Date,
      default: null,
    },
    googleId: {
      type: String,
      trim: true,
      maxlength: 128,
      default: undefined,
    },
    authProvider: {
      type: String,
      enum: ['EMAIL_OTP', 'GOOGLE', 'BOTH'],
      default: 'EMAIL_OTP',
    },
    role: {
      type: String,
      enum: ['PROVIDER'],
      default: 'PROVIDER',
    },
    status: {
      type: String,
      enum: ['ACTIVE', 'SUSPENDED'],
      default: 'ACTIVE',
      index: true,
    },
    suspensionReason: {
      type: String,
      trim: true,
      maxlength: 500,
      default: '',
    },
    suspendedAt: {
      type: Date,
      default: null,
    },
    // Preserved for backward compatibility with existing records
    verifiedAt: {
      type: Date,
      default: null,
    },
    sessionTokenHash: {
      type: String,
      default: null,
      index: true,
    },
    sessionExpiresAt: {
      type: Date,
      default: null,
    },
    lastLoginAt: {
      type: Date,
      default: null,
    },
    applicationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Lead',
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

// Unique phone index for non-empty phones without breaking accounts created without a phone yet
providerAccountSchema.index(
  { phone: 1 },
  {
    unique: true,
    partialFilterExpression: { phone: { $type: 'string', $gt: '' } },
  }
);

// Unique email index scoped to email-verified provider accounts for safe backward compatibility
providerAccountSchema.index(
  { email: 1 },
  {
    unique: true,
    partialFilterExpression: { emailVerified: true },
  }
);

// Unique Google subject identifier index for accounts linked with Google Sign-In
providerAccountSchema.index(
  { googleId: 1 },
  {
    unique: true,
    partialFilterExpression: { googleId: { $type: 'string', $gt: '' } },
  }
);

providerAccountSchema.statics.hashSessionToken = function (token) {
  if (!token || typeof token !== 'string') return '';
  return crypto.createHash('sha256').update(token).digest('hex');
};

function hasPartialStringGtEmpty(expr, field) {
  if (!expr || typeof expr !== 'object' || Object.keys(expr).length !== 1) return false;
  const f = expr[field];
  return Boolean(f && typeof f === 'object' && f.$type === 'string' && f.$gt === '');
}

function isExactSingleFieldKey(key, field) {
  return Boolean(key && typeof key === 'object' && Object.keys(key).length === 1 && key[field] === 1);
}

export const PROVIDER_ACCOUNT_INDEX_SPECS = [
  {
    name: 'phone_1',
    field: 'phone',
    keys: { phone: 1 },
    options: {
      name: 'phone_1',
      unique: true,
      partialFilterExpression: { phone: { $type: 'string', $gt: '' } },
    },
    matches: (idx) =>
      Boolean(
        idx &&
          idx.name === 'phone_1' &&
          isExactSingleFieldKey(idx.key, 'phone') &&
          idx.unique === true &&
          !idx.sparse &&
          hasPartialStringGtEmpty(idx.partialFilterExpression, 'phone')
      ),
    mismatchReason:
      'Legacy or mismatched phone index lacks { name: "phone_1", unique: true, partialFilterExpression: { phone: { $type: "string", $gt: "" } } }',
    missingReason: 'Missing phone_1 partial unique index',
  },
  {
    name: 'email_1',
    field: 'email',
    keys: { email: 1 },
    options: {
      name: 'email_1',
      unique: true,
      partialFilterExpression: { emailVerified: true },
    },
    matches: (idx) =>
      Boolean(
        idx &&
          idx.name === 'email_1' &&
          isExactSingleFieldKey(idx.key, 'email') &&
          idx.unique === true &&
          !idx.sparse &&
          idx.partialFilterExpression?.emailVerified === true &&
          Object.keys(idx.partialFilterExpression).length === 1
      ),
    mismatchReason:
      'Mismatched email index lacks { name: "email_1", unique: true, partialFilterExpression: { emailVerified: true } }',
    missingReason: 'Missing email_1 partial unique index',
  },
  {
    name: 'googleId_1',
    field: 'googleId',
    keys: { googleId: 1 },
    options: {
      name: 'googleId_1',
      unique: true,
      partialFilterExpression: { googleId: { $type: 'string', $gt: '' } },
    },
    matches: (idx) =>
      Boolean(
        idx &&
          idx.name === 'googleId_1' &&
          isExactSingleFieldKey(idx.key, 'googleId') &&
          idx.unique === true &&
          !idx.sparse &&
          hasPartialStringGtEmpty(idx.partialFilterExpression, 'googleId')
      ),
    mismatchReason:
      'Mismatched googleId index lacks { name: "googleId_1", unique: true, partialFilterExpression: { googleId: { $type: "string", $gt: "" } } }',
    missingReason: 'Missing googleId_1 partial unique index',
  },
];

const EXPECTED_KNOWN_INDEX_NAMES = new Set([
  '_id_',
  'phone_1',
  'email_1',
  'googleId_1',
  'status_1',
  'sessionTokenHash_1',
]);

/**
 * Read-only diagnostic that verifies MongoDB indexes on `provideraccounts` match the
 * partial-unique constraints defined in this schema, including detecting custom-named
 * conflicting indexes on phone/email/googleId without implicitly creating collections/indexes.
 */
export async function inspectProviderAccountIndexes(options = {}) {
  const col = options.collection || ProviderAccount.collection;
  const colName = col?.collectionName || 'provideraccounts';

  let collectionMissing = false;
  let indexes = [];

  if (!options.collection && mongoose.connection?.db) {
    const existingCols = await mongoose.connection.db
      .listCollections({ name: colName }, { nameOnly: true })
      .toArray();
    if (existingCols.length === 0) {
      collectionMissing = true;
    }
  } else if (options.collectionExists === false) {
    collectionMissing = true;
  }

  if (!collectionMissing) {
    try {
      indexes = await col.indexes();
    } catch (err) {
      if (err?.code === 26 || /ns does not exist|namespace.*not found/i.test(err?.message || '')) {
        collectionMissing = true;
        indexes = [];
      } else {
        throw err;
      }
    }
  }

  const issues = [];
  const managedIndexNames = new Set();

  for (const spec of PROVIDER_ACCOUNT_INDEX_SPECS) {
    // Match both by expected index name AND by key pattern on the target field
    const relatedIndexes = indexes.filter(
      (idx) => idx.name === spec.name || isExactSingleFieldKey(idx.key, spec.field)
    );
    for (const idx of relatedIndexes) {
      managedIndexNames.add(idx.name);
    }

    const conforming = relatedIndexes.find((idx) => spec.matches(idx));
    const conflicting = relatedIndexes.filter((idx) => !spec.matches(idx));

    for (const badIdx of conflicting) {
      issues.push({
        index: badIdx.name,
        field: spec.field,
        action: badIdx.name === spec.name && !conforming ? 'DROP_AND_RECREATE' : 'DROP',
        reason:
          badIdx.name !== spec.name
            ? `Conflicting custom-named index "${badIdx.name}" on "${spec.field}": ${spec.mismatchReason}`
            : spec.mismatchReason,
        current: badIdx,
      });
    }

    if (!conforming) {
      const alreadyMarkedRecreate = conflicting.some((idx) => idx.name === spec.name);
      if (!alreadyMarkedRecreate) {
        issues.push({
          index: spec.name,
          field: spec.field,
          action: 'CREATE',
          reason: spec.missingReason,
          current: null,
        });
      }
    }
  }

  // Detect any custom/unrelated indexes not defined by this schema so operators can review them
  const unexpectedIndexes = indexes.filter(
    (idx) => !EXPECTED_KNOWN_INDEX_NAMES.has(idx.name) && !managedIndexNames.has(idx.name)
  );

  return {
    ok: issues.length === 0,
    collectionMissing,
    issues,
    indexes,
    unexpectedIndexes,
  };
}

export const ProviderAccount = mongoose.model('ProviderAccount', providerAccountSchema);
export default ProviderAccount;
