import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizePurchasedAt, parsePurchaseInput, purchaseInputValue, formatPurchaseDate } from '../public/purchase-date.mjs';

test('calendar and both timestamp units represent the same instant in UTC+8', () => {
  const iso = '2026-11-05T02:30:45.123Z';
  assert.equal(parsePurchaseInput('2026-11-05T10:30:45.123'), iso);
  for (const mode of ['date', 'seconds', 'milliseconds']) {
    assert.equal(parsePurchaseInput(purchaseInputValue(iso, mode), mode), iso);
  }
  assert.equal(parsePurchaseInput('2026-11-05T10:30'), '2026-11-05T02:30:00.000Z');
  assert.equal(formatPurchaseDate(iso), '2026-11-05 10:30');
  assert.equal(formatPurchaseDate('2026-11-04T18:30:00.000Z'), '2026-11-05 02:30');
});

test('empty values stay optional, timestamp zero is valid, and milliseconds round-trip without loss', () => {
  assert.equal(normalizePurchasedAt(undefined), null);
  assert.equal(normalizePurchasedAt(null), null);
  assert.equal(purchaseInputValue(null), '');
  for (const mode of ['date', 'seconds', 'milliseconds']) assert.equal(parsePurchaseInput('  ', mode), null);
  assert.equal(parsePurchaseInput('0', 'seconds'), '1970-01-01T00:00:00.000Z');
  assert.equal(parsePurchaseInput(' 1793845845.001 ', 'seconds'), '2026-11-05T02:30:45.001Z');
  for (const iso of ['1970-01-01T00:00:00.001Z', '2000-02-29T03:04:05.010Z', '9999-12-31T15:59:59.999Z']) {
    for (const mode of ['date', 'seconds', 'milliseconds']) assert.equal(parsePurchaseInput(purchaseInputValue(iso, mode), mode), iso);
  }
});

test('invalid dates, wrong timestamp units, overflow and executable-looking input are rejected', () => {
  for (const input of ['2026-02-29T10:00', '2026-04-31T10:00', '2026-11-05T24:00', '2026-13-01T00:00', '2026-11-05', '1969-12-31T23:00', '10000-01-01T00:00', '<script>']) {
    assert.throws(() => parsePurchaseInput(input), RangeError);
  }
  for (const mode of ['seconds', 'milliseconds']) {
    for (const input of ['-1', 'NaN', 'Infinity', '1e9', '0x10', '12abc', '9'.repeat(18), '<img>']) assert.throws(() => parsePurchaseInput(input, mode), RangeError);
  }
  assert.throws(() => parsePurchaseInput('1793845845000', 'seconds'), RangeError);
  assert.throws(() => parsePurchaseInput('1793845845.1234', 'seconds'), RangeError);
  assert.throws(() => parsePurchaseInput('1793845845.1', 'milliseconds'), RangeError);
  for (const input of ['', 0, {}, '2026-02-29T00:00:00.000Z', '2026-11-05', '2026-11-05T10:30:00+08:00']) assert.throws(() => normalizePurchasedAt(input), RangeError);
});
