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

test('resolves "próxima sexta" and similar to the next occurrence of the weekday', () => {
  // Segunda, 09/11/2026: em produção, "próxima sexta" virou 10/11 (uma terça) no texto do modelo.
  for (const text of ['sexta', 'próxima sexta', 'na próxima sexta-feira', 'sexta que vem', 'nesta sexta', 'Próxima Sexta Feira']) {
    assert.equal(parseDate(text, runtime, at('2026-11-09T12:00'))?.toISODate(), '2026-11-13', text);
  }
  assert.equal(parseDate('próximo sábado', runtime, at('2026-11-09T12:00')).toISODate(), '2026-11-14');
  assert.equal(parseDate('proxima semana', runtime, at('2026-11-09T12:00')), null);
});

test('gives the model a table of upcoming days with weekdays', async () => {
  process.env.TELEGRAM_BOT_TOKEN ||= 'test-token';
  const { upcomingDaysTable } = await import('../src/ai.js');
  const table = upcomingDaysTable(runtime, DateTime.fromISO('2026-11-09T12:00', { zone: runtime.timezone }), 7);
  assert.match(table, /^segunda-feira 09\/11\/2026 \(hoje\); terça-feira 10\/11\/2026 \(amanhã\);/);
  assert.match(table, /sexta-feira 13\/11\/2026/);
});

// Terça, 10/11/2026: "sexta que vem" virou 13/11 num teste e 20/11 em outro.
// Regra da barbearia: "sexta que vem" é a sexta desta semana; o ambíguo vira pergunta.
test('"sexta que vem" is the coming Friday; ambiguous expressions are not resolved', () => {
  const tuesday = at('2026-11-10T21:00');
  for (const text of ['sexta que vem', 'próxima sexta', 'nesta sexta', 'sexta']) {
    assert.equal(parseDate(text, runtime, tuesday)?.toISODate(), '2026-11-13', text);
  }
  for (const text of ['sexta da semana que vem', 'semana que vem', 'a outra sexta', 'daqui a 15 dias']) {
    assert.equal(parseDate(text, runtime, tuesday), null, text);
  }
});

test('on a Friday, "sexta que vem" is the following Friday', () => {
  assert.equal(parseDate('sexta que vem', runtime, at('2026-11-13T10:00'))?.toISODate(), '2026-11-20');
});
