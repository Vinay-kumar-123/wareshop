/**
 * WARERENT Frontend Currency Formatting & Pricing Validation Utilities
 */

export const MAX_PRICE_AMOUNT = 1_000_000_000;

const inrFormatter = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});

const VALID_DECIMAL_STRING_REGEX = /^\d+(?:\.\d{1,2})?$/;
const NEGATIVE_DECIMAL_STRING_REGEX = /^-\d+(?:\.\d+)?$/;

/**
 * Checks whether a priceRange object holds valid finite non-negative min/max numbers.
 */
export function hasValidPriceRange(priceRange) {
  if (!priceRange || typeof priceRange !== 'object') return false;
  const { min, max } = priceRange;
  return (
    typeof min === 'number' &&
    typeof max === 'number' &&
    Number.isFinite(min) &&
    Number.isFinite(max) &&
    min >= 0 &&
    max >= min &&
    max <= MAX_PRICE_AMOUNT
  );
}

/**
 * Formats a finite non-negative numeric amount as INR using Indian grouping.
 */
export function formatInrAmount(amount) {
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) {
    return '';
  }
  const normalized = amount === 0 ? 0 : amount;
  return inrFormatter.format(normalized);
}

/**
 * Formats an optional priceRange object for customer, portal, and admin displays:
 *   { min: 5000, max: 25000 }     -> "₹5,000 – ₹25,000"
 *   { min: 10000, max: 10000 }    -> "₹10,000"
 *   { min: 100000, max: 250000 }  -> "₹1,00,000 – ₹2,50,000"
 *   null / missing / invalid      -> "Contact for pricing" (or custom fallback)
 */
export function formatPriceRange(priceRange, fallback = 'Contact for pricing') {
  if (!hasValidPriceRange(priceRange)) {
    return fallback;
  }
  const minText = formatInrAmount(priceRange.min);
  const maxText = formatInrAmount(priceRange.max);
  if (!minText || !maxText) {
    return fallback;
  }
  if (priceRange.min === priceRange.max) {
    return minText;
  }
  return `${minText} – ${maxText}`;
}

/**
 * Converts a stored numeric price (including 0) into form input text.
 */
export function toPriceInputString(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return String(value === 0 ? 0 : value);
  }
  return '';
}

function parseSinglePriceInput(rawVal) {
  const trimmed = String(rawVal ?? '').trim();
  if (trimmed === '') {
    return { isEmpty: true, ok: true, value: null };
  }
  if (NEGATIVE_DECIMAL_STRING_REGEX.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isFinite(num) && num < 0) {
      return { isEmpty: false, ok: false, message: 'Price cannot be negative.' };
    }
    return { isEmpty: false, ok: false, message: 'Please enter a valid price.' };
  }
  if (!VALID_DECIMAL_STRING_REGEX.test(trimmed)) {
    return { isEmpty: false, ok: false, message: 'Please enter a valid price.' };
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed > MAX_PRICE_AMOUNT) {
    return { isEmpty: false, ok: false, message: 'Please enter a valid price.' };
  }
  return { isEmpty: false, ok: true, value: parsed === 0 ? 0 : parsed };
}

/**
 * Validates starting and maximum price form inputs using the same contract as the backend API.
 * Returns `{ ok, isEmpty, value: { min, max } | null, errors: { priceMin?, priceMax? } }`.
 */
export function validatePriceRangeInputs(minRaw, maxRaw) {
  const minRes = parseSinglePriceInput(minRaw);
  const maxRes = parseSinglePriceInput(maxRaw);
  const errors = {};

  if (!minRes.ok) {
    errors.priceMin = minRes.message;
  }
  if (!maxRes.ok) {
    errors.priceMax = maxRes.message;
  }
  if (Object.keys(errors).length > 0) {
    return { ok: false, isEmpty: false, value: null, errors };
  }

  if (minRes.isEmpty && maxRes.isEmpty) {
    return { ok: true, isEmpty: true, value: null, errors: {} };
  }

  if (minRes.isEmpty) {
    errors.priceMin = 'Please enter both starting and maximum prices.';
    return { ok: false, isEmpty: false, value: null, errors };
  }
  if (maxRes.isEmpty) {
    errors.priceMax = 'Please enter both starting and maximum prices.';
    return { ok: false, isEmpty: false, value: null, errors };
  }

  if (maxRes.value < minRes.value) {
    errors.priceMax = 'Maximum price cannot be less than starting price.';
    return { ok: false, isEmpty: false, value: null, errors };
  }

  return {
    ok: true,
    isEmpty: false,
    value: { min: minRes.value, max: maxRes.value },
    errors: {},
  };
}
