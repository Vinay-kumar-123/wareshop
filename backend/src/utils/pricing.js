/**
 * Monetary pricing validation, normalization, and safe serialization utilities.
 * All business listing prices are represented as optional INR numeric ranges:
 *   priceRange: { min: Number, max: Number } | null
 */

export const MAX_PRICE_AMOUNT = 1_000_000_000; // ₹100 Crore upper bound (safe below Number.MAX_SAFE_INTEGER)

const VALID_DECIMAL_STRING_REGEX = /^\d+(?:\.\d{1,2})?$/;
const NEGATIVE_DECIMAL_STRING_REGEX = /^-\d+(?:\.\d+)?$/;

function isPlainObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

/**
 * Parses a single monetary input without silent rounding and rejecting empty/null as zero.
 * Zero (0 / "0" / "0.00") is explicitly valid and distinguished from empty/missing.
 */
export function parseMonetaryAmount(rawVal, fieldName = 'priceRange') {
  if (rawVal === undefined || rawVal === null) {
    return { isEmpty: true, ok: true, value: null };
  }

  if (typeof rawVal === 'string') {
    const trimmed = rawVal.trim();
    if (trimmed === '') {
      return { isEmpty: true, ok: true, value: null };
    }

    if (NEGATIVE_DECIMAL_STRING_REGEX.test(trimmed)) {
      const numericNeg = Number(trimmed);
      if (Number.isFinite(numericNeg) && numericNeg < 0) {
        return { isEmpty: false, ok: false, field: fieldName, message: 'Price cannot be negative.' };
      }
      // "-0" / "-0.00" is still malformed negative sign notation cleanly rejected
      return { isEmpty: false, ok: false, field: fieldName, message: 'Please enter a valid price.' };
    }

    if (!VALID_DECIMAL_STRING_REGEX.test(trimmed)) {
      // Check if it looks like a numeric string with >2 decimal places for a clear error
      if (/^\d+\.\d{3,}$/.test(trimmed)) {
        return {
          isEmpty: false,
          ok: false,
          field: fieldName,
          message: 'Please enter a valid price with up to two decimal places.',
        };
      }
      return { isEmpty: false, ok: false, field: fieldName, message: 'Please enter a valid price.' };
    }

    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed > MAX_PRICE_AMOUNT) {
      return {
        isEmpty: false,
        ok: false,
        field: fieldName,
        message: 'Please enter a valid price within the allowed maximum limit.',
      };
    }

    return {
      isEmpty: false,
      ok: true,
      value: parsed === 0 ? 0 : parsed,
    };
  }

  if (typeof rawVal === 'number') {
    if (!Number.isFinite(rawVal)) {
      return { isEmpty: false, ok: false, field: fieldName, message: 'Please enter a valid price.' };
    }
    if (rawVal < 0) {
      return { isEmpty: false, ok: false, field: fieldName, message: 'Price cannot be negative.' };
    }
    if (Object.is(rawVal, -0)) {
      return { isEmpty: false, ok: false, field: fieldName, message: 'Please enter a valid price.' };
    }
    if (rawVal > MAX_PRICE_AMOUNT) {
      return {
        isEmpty: false,
        ok: false,
        field: fieldName,
        message: 'Please enter a valid price within the allowed maximum limit.',
      };
    }

    // Reject precision > 2 decimal places without silently rounding
    const roundedCents = Math.round(rawVal * 100);
    if (roundedCents / 100 !== rawVal) {
      return {
        isEmpty: false,
        ok: false,
        field: fieldName,
        message: 'Please enter a valid price with up to two decimal places.',
      };
    }

    return {
      isEmpty: false,
      ok: true,
      value: rawVal === 0 ? 0 : rawVal,
    };
  }

  // Reject booleans, arrays, objects, functions, symbols
  return { isEmpty: false, ok: false, field: fieldName, message: 'Please enter a valid price.' };
}

/**
 * Validates and normalizes `priceRange` from either JSON payloads (`raw.priceRange`)
 * or multipart/form-data bracket keys (`raw['priceRange[min]']`, `raw['priceRange[max]']`).
 *
 * Returns:
 *   { ok: true, supplied: boolean, cleared: boolean, value: { min, max } | null }
 *   or { ok: false, supplied: true, field, message }
 */
export function validateAndNormalizePriceRange(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      ok: false,
      supplied: true,
      field: 'priceRange',
      message: 'Please enter a valid price.',
    };
  }

  // Reject unexpected bracket/dot sub-keys under priceRange (e.g. priceRange[currency])
  const bracketKeys = Object.keys(raw).filter(
    (k) => k.startsWith('priceRange[') || k.startsWith('priceRange.')
  );
  for (const k of bracketKeys) {
    if (k !== 'priceRange[min]' && k !== 'priceRange[max]') {
      return {
        ok: false,
        supplied: true,
        field: 'priceRange',
        message: `Unsupported pricing field "${k}".`,
      };
    }
  }

  const hasDirectPriceRange = Object.prototype.hasOwnProperty.call(raw, 'priceRange');
  const hasBracketMin = Object.prototype.hasOwnProperty.call(raw, 'priceRange[min]');
  const hasBracketMax = Object.prototype.hasOwnProperty.call(raw, 'priceRange[max]');
  const hasBracketKeys = hasBracketMin || hasBracketMax;

  if (hasDirectPriceRange && hasBracketKeys) {
    return {
      ok: false,
      supplied: true,
      field: 'priceRange',
      message: 'Conflicting pricing fields in request payload.',
    };
  }

  if (!hasDirectPriceRange && !hasBracketKeys) {
    return {
      ok: true,
      supplied: false,
      cleared: false,
      value: null,
    };
  }

  let rawMin;
  let rawMax;

  if (hasBracketKeys) {
    rawMin = raw['priceRange[min]'];
    rawMax = raw['priceRange[max]'];
  } else {
    const candidate = raw.priceRange;
    if (candidate === null || candidate === undefined || candidate === '') {
      return {
        ok: true,
        supplied: true,
        cleared: true,
        value: null,
      };
    }

    if (!isPlainObject(candidate)) {
      return {
        ok: false,
        supplied: true,
        field: 'priceRange',
        message: 'Please enter a valid price.',
      };
    }

    for (const subKey of Object.keys(candidate)) {
      if (subKey !== 'min' && subKey !== 'max') {
        return {
          ok: false,
          supplied: true,
          field: 'priceRange',
          message: `Unsupported pricing property "${subKey}".`,
        };
      }
    }

    rawMin = candidate.min;
    rawMax = candidate.max;
  }

  const minRes = parseMonetaryAmount(rawMin, 'priceRange.min');
  const maxRes = parseMonetaryAmount(rawMax, 'priceRange.max');

  if (!minRes.ok) {
    return { ok: false, supplied: true, field: minRes.field, message: minRes.message };
  }
  if (!maxRes.ok) {
    return { ok: false, supplied: true, field: maxRes.field, message: maxRes.message };
  }

  if (minRes.isEmpty && maxRes.isEmpty) {
    return {
      ok: true,
      supplied: true,
      cleared: true,
      value: null,
    };
  }

  if (minRes.isEmpty || maxRes.isEmpty) {
    return {
      ok: false,
      supplied: true,
      field: minRes.isEmpty ? 'priceRange.min' : 'priceRange.max',
      message: 'Please enter both starting and maximum prices.',
    };
  }

  if (maxRes.value < minRes.value) {
    return {
      ok: false,
      supplied: true,
      field: 'priceRange.max',
      message: 'Maximum price cannot be less than starting price.',
    };
  }

  return {
    ok: true,
    supplied: true,
    cleared: false,
    value: {
      min: minRes.value,
      max: maxRes.value,
    },
  };
}

/**
 * Safely serializes persisted priceRange for public, portal, and admin DTOs.
 * Returns null if absent, partial, or non-finite so missing prices never render "0" or "NaN".
 */
export function serializePriceRange(rawPriceRange) {
  if (!rawPriceRange || typeof rawPriceRange !== 'object') return null;
  const { min, max } = rawPriceRange;
  if (
    typeof min !== 'number' ||
    typeof max !== 'number' ||
    !Number.isFinite(min) ||
    !Number.isFinite(max) ||
    min < 0 ||
    max < min ||
    max > MAX_PRICE_AMOUNT
  ) {
    return null;
  }
  return {
    min: min === 0 ? 0 : min,
    max: max === 0 ? 0 : max,
  };
}

export default {
  MAX_PRICE_AMOUNT,
  parseMonetaryAmount,
  validateAndNormalizePriceRange,
  serializePriceRange,
};
