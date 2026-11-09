import test from 'node:test';
import assert from 'node:assert/strict';
import { DateTime } from 'luxon';
import { parseDate } from '../src/date.js';
import { defaultBusinessRuntime as runtime } from '../src/business.js';

const at = (iso) => ({ now: DateTime.fromISO(iso, { zone: runtime.timezone }) });

test('reads a January date typed in December as next year', () => {
  assert.equal(parseDate('05/01', runtime, at('2026-12-20T10:00')).toISODate(), '2027-01-05');
  assert.equal(parseDate('2-3', runtime, at('2026-11-09T10:00')).toISODate(), '2027-03-02');
});

test('keeps a recently passed date in the past so the customer is warned', () => {
  assert.equal(parseDate('09/11', runtime, at('2026-11-10T10:00')).toISODate(), '2026-11-09');
  assert.equal(parseDate('10/06', runtime, at('2026-11-09T10:00')).toISODate(), '2026-06-10');
});

test('keeps dates in the current year and explicit years unchanged', () => {
  assert.equal(parseDate('25/12', runtime, at('2026-11-09T10:00')).toISODate(), '2026-12-25');
  assert.equal(parseDate('05/01/2026', runtime, at('2026-12-20T10:00')).toISODate(), '2026-01-05');
  assert.equal(parseDate('05/01/27', runtime, at('2026-12-20T10:00')).toISODate(), '2027-01-05');
});

test('rejects invalid dates instead of shifting them to another year', () => {
  assert.equal(parseDate('31/02', runtime, at('2026-12-20T10:00')), null);
  assert.equal(parseDate('29/02', runtime, at('2026-11-09T10:00')), null, '2026 não é bissexto');
  assert.equal(parseDate('29/02', runtime, at('2027-11-09T10:00')).toISODate(), '2028-02-29');
});

test('resolves relative words against the injected clock', () => {
  assert.equal(parseDate('amanhã', runtime, at('2026-12-31T22:00')).toISODate(), '2027-01-01');
  assert.equal(parseDate('segunda', runtime, at('2026-11-09T10:00')).toISODate(), '2026-11-16');
});
