import ProviderAccount from '../models/ProviderAccount.js';

export function isDuplicateKeyError(err) {
  return Boolean(err && (err.code === 11000 || err.code === 11001));
}

export function getDuplicateKeyField(err) {
  const patternKeys = err?.keyPattern ? Object.keys(err.keyPattern) : [];
  if (patternKeys.length > 0) return patternKeys[0];
  const valueKeys = err?.keyValue ? Object.keys(err.keyValue) : [];
  if (valueKeys.length > 0) return valueKeys[0];
  const msg = String(err?.message || '');
  if (/\bphone_1\b|dup key:\s*\{\s*phone\s*:/i.test(msg)) return 'phone';
  if (/\bgoogleId_1\b|dup key:\s*\{\s*googleId\s*:/i.test(msg)) return 'googleId';
  if (/\bemail_1\b|dup key:\s*\{\s*email\s*:/i.test(msg)) return 'email';
  return '';
}

export function isLegacyNullPhoneIndexConflict(err, attemptedPhone = '') {
  if (!isDuplicateKeyError(err)) return false;
  const dupField = getDuplicateKeyField(err);
  const dupVal = err?.keyValue?.[dupField];
  return dupField === 'phone' && (!attemptedPhone || dupVal === null || dupVal === '');
}

export function createPhoneConflictError() {
  const err = new Error('This mobile number is already associated with another provider account.');
  err.statusCode = 409;
  err.code = 'PHONE_CONFLICT';
  err.exposeCode = true;
  return err;
}

/**
 * Verifies that a normalized 10-digit Indian mobile number is not already claimed
 * by a different ProviderAccount. Never leaks any details about the owning account.
 */
export async function assertPhoneNotClaimedByOtherAccount({ phone, excludeAccountId = null }) {
  if (!phone) return;
  const query = { phone };
  if (excludeAccountId) {
    query._id = { $ne: excludeAccountId };
  }
  const existing = await ProviderAccount.findOne(query).select('_id').lean();
  if (existing) {
    throw createPhoneConflictError();
  }
}

/**
 * Maps a ProviderAccount duplicate-key save/create error into a safe HTTP status/code/message.
 * Returns null if the error is not a duplicate-key conflict so callers can rethrow it.
 */
export function mapProviderAccountSaveError(err, attemptedPhone = '') {
  if (!isDuplicateKeyError(err)) return null;

  if (isLegacyNullPhoneIndexConflict(err, attemptedPhone)) {
    return {
      statusCode: 503,
      code: 'ACCOUNT_INDEX_MIGRATION_REQUIRED',
      message:
        'We are experiencing a temporary database configuration issue while saving your account. Please try again shortly.',
    };
  }

  const dupField = getDuplicateKeyField(err);
  if (dupField === 'phone') {
    return {
      statusCode: 409,
      code: 'PHONE_CONFLICT',
      message: 'This mobile number is already associated with another provider account.',
    };
  }
  if (dupField === 'email') {
    return {
      statusCode: 409,
      code: 'EMAIL_CONFLICT',
      message: 'This email address is already associated with another provider account.',
    };
  }
  if (dupField === 'googleId') {
    return {
      statusCode: 409,
      code: 'GOOGLE_ACCOUNT_CONFLICT',
      message: 'This Google account is already associated with another provider account.',
    };
  }

  return {
    statusCode: 409,
    code: 'DUPLICATE_KEY',
    message: 'A conflicting provider account already exists.',
  };
}

export default {
  isDuplicateKeyError,
  getDuplicateKeyField,
  isLegacyNullPhoneIndexConflict,
  createPhoneConflictError,
  assertPhoneNotClaimedByOtherAccount,
  mapProviderAccountSaveError,
};
