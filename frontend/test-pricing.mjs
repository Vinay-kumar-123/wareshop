import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  formatPriceRange,
  hasValidPriceRange,
  toPriceInputString,
  validatePriceRangeInputs,
  MAX_PRICE_AMOUNT,
} from './src/utils/pricing.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}\n        -> ${err.message}`);
  }
}

console.log('\n================================================================');
console.log(' WARERENT — FRONTEND PRICING FORMATTING & VALIDATION TESTS');
console.log('================================================================\n');

test('F-UI.1 Customer INR currency formatting matches en-IN contract cleanly', () => {
  assert(formatPriceRange({ min: 5000, max: 25000 }) === '₹5,000 – ₹25,000');
  assert(formatPriceRange({ min: 10000, max: 10000 }) === '₹10,000');
  assert(formatPriceRange({ min: 100000, max: 250000 }) === '₹1,00,000 – ₹2,50,000');
  assert(formatPriceRange({ min: 0, max: 0 }) === '₹0');
  assert(formatPriceRange({ min: 0, max: 5000 }) === '₹0 – ₹5,000');
  assert(formatPriceRange({ min: 5000.5, max: 7500.75 }) === '₹5,000.5 – ₹7,500.75');

  // Missing / malformed fallback
  for (const bad of [null, undefined, {}, { min: 100 }, { max: 200 }, { min: NaN, max: 5 }, { min: 200, max: 100 }]) {
    const out = formatPriceRange(bad);
    assert(out === 'Contact for pricing', `Expected Contact for pricing for ${JSON.stringify(bad)}, got ${out}`);
    assert(!/NaN|undefined|null/i.test(out));
  }
});

test('F-UI.2 Form pricing validator matches inline messages and rejects invalid inputs', () => {
  assert(validatePriceRangeInputs('', '').isEmpty === true && validatePriceRangeInputs('', '').value === null);
  assert(validatePriceRangeInputs('0', '5000').ok === true && validatePriceRangeInputs('0', '5000').value.min === 0);
  assert(validatePriceRangeInputs('1000.25', '2000.50').value.max === 2000.5);

  const missingMax = validatePriceRangeInputs('5000', '');
  assert(!missingMax.ok && missingMax.errors.priceMax === 'Please enter both starting and maximum prices.');

  const missingMin = validatePriceRangeInputs('', '25000');
  assert(!missingMin.ok && missingMin.errors.priceMin === 'Please enter both starting and maximum prices.');

  const maxLtMin = validatePriceRangeInputs('25000', '5000');
  assert(!maxLtMin.ok && maxLtMin.errors.priceMax === 'Maximum price cannot be less than starting price.');

  const negMin = validatePriceRangeInputs('-100', '500');
  assert(!negMin.ok && negMin.errors.priceMin === 'Price cannot be negative.');

  const prec = validatePriceRangeInputs('100.123', '500');
  assert(!prec.ok && prec.errors.priceMin === 'Please enter a valid price.');

  const sci = validatePriceRangeInputs('1e5', '200000');
  assert(!sci.ok && sci.errors.priceMin === 'Please enter a valid price.');

  const huge = validatePriceRangeInputs('0', String(MAX_PRICE_AMOUNT + 1));
  assert(!huge.ok && huge.errors.priceMax === 'Please enter a valid price.');
});

test('F-UI.3 Prefill string conversion preserves explicit zero and clears absent values', () => {
  assert(toPriceInputString(0) === '0');
  assert(toPriceInputString(5000.5) === '5000.5');
  assert(toPriceInputString(null) === '' && toPriceInputString(undefined) === '');
  assert(hasValidPriceRange({ min: 0, max: 0 }) === true);
  assert(hasValidPriceRange({ min: -1, max: 10 }) === false);
});

test('F-UI.4 UI components integrate accessible labels, mobile stack layout, wheel guard, and public displays', () => {
  const partnerSrc = fs.readFileSync(path.join(__dirname, 'src/pages/partners/BecomePartnerPage.jsx'), 'utf8');
  assert(partnerSrc.includes('Pricing Details'), 'Missing Pricing Details heading');
  assert(partnerSrc.includes('Starting Price (₹)') && partnerSrc.includes('Maximum Price (₹)'), 'Missing accessible INR labels');
  assert(partnerSrc.includes('Help customers understand your pricing before contacting you.'), 'Missing supporting text');
  assert(partnerSrc.includes('Enter the approximate price range for your services or offerings.'), 'Missing helper text');
  assert(partnerSrc.includes('inputMode="decimal"') && partnerSrc.includes('e.currentTarget.blur()'), 'Missing mobile decimal inputMode & wheel protection');
  assert(partnerSrc.includes("payload.append('priceRange[min]'") && partnerSrc.includes("payload.append('priceRange[max]'"), 'Missing FormData priceRange wiring');

  const cardSrc = fs.readFileSync(path.join(__dirname, 'src/components/marketplace/ProviderCard.jsx'), 'utf8');
  assert(cardSrc.includes('formatPriceRange(provider.priceRange)'), 'ProviderCard must format provider.priceRange');

  const detailSrc = fs.readFileSync(path.join(__dirname, 'src/pages/providers/ProviderProfilePage.jsx'), 'utf8');
  assert(
    detailSrc.includes('formatPriceRange(provider.priceRange)') &&
      detailSrc.includes('Indicative pricing. Contact the provider for an exact quote.'),
    'ProviderProfilePage must display formatted price range and indicative pricing disclaimer'
  );
});

console.log('\n================================================================');
console.log(` SUMMARY: ${passed} passed, ${failed} failed (Total: ${passed + failed})`);
console.log('================================================================\n');

if (failed > 0) {
  process.exit(1);
}
