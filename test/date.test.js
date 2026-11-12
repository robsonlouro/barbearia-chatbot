import test from 'node:test';
import assert from 'node:assert/strict';
import { Settings, DateTime } from 'luxon';

process.env.TELEGRAM_BOT_TOKEN ||= 'test-token';
const { parseDate } = await import('../src/date.js');
const { upcomingDaysTable } = await import('../src/ai.js');

// Segunda-feira, 09/11/2026: o dia em que "próxima sexta" virou 10/11 (uma terça).
const MONDAY = DateTime.fromISO('2026-11-09T12:00:00', { zone: 'America/Sao_Paulo' });
test.beforeEach(() => { Settings.now = () => MONDAY.toMillis(); });
test.afterEach(() => { Settings.now = () => Date.now(); });

test('resolves Friday expressions to the next Friday', () => {
  for (const text of ['sexta', 'na sexta', 'sexta-feira', 'próxima sexta', 'na próxima sexta-feira', 'sexta que vem', 'nesta sexta', 'Próxima Sexta Feira']) {
    assert.equal(parseDate(text)?.toISODate(), '2026-11-13', text);
  }
});

test('resolves other weekdays and keeps the same weekday a week ahead', () => {
  assert.equal(parseDate('terça')?.toISODate(), '2026-11-10');
  assert.equal(parseDate('próximo sábado')?.toISODate(), '2026-11-14');
  assert.equal(parseDate('segunda que vem')?.toISODate(), '2026-11-16');
  assert.equal(parseDate('proxima semana'), null);
});

test('lists upcoming days with weekdays for the model', () => {
  const table = upcomingDaysTable(MONDAY, 7);
  assert.match(table, /^segunda-feira 09\/11\/2026 \(hoje\); terça-feira 10\/11\/2026 \(amanhã\);/);
  assert.match(table, /sexta-feira 13\/11\/2026/);
  assert.equal(table.split('; ').length, 7);
});

// Terça, 10/11/2026: "sexta que vem" virou 13/11 num teste e 20/11 em outro.
// Regra da barbearia: "sexta que vem" é a sexta desta semana; o ambíguo vira pergunta.
test('"sexta que vem" is the coming Friday; ambiguous expressions are not resolved', () => {
  const tuesday = DateTime.fromISO('2026-11-10T21:00:00', { zone: 'America/Sao_Paulo' }).toMillis();
  Settings.now = () => tuesday;
  for (const text of ['sexta que vem', 'próxima sexta', 'nesta sexta', 'sexta']) {
    assert.equal(parseDate(text)?.toISODate(), '2026-11-13', text);
  }
  for (const text of ['sexta da semana que vem', 'semana que vem', 'a outra sexta', 'daqui a 15 dias']) {
    assert.equal(parseDate(text), null, text);
  }
});

test('on a Friday, "sexta que vem" is the following Friday', () => {
  const friday = DateTime.fromISO('2026-11-13T10:00:00', { zone: 'America/Sao_Paulo' }).toMillis();
  Settings.now = () => friday;
  assert.equal(parseDate('sexta que vem')?.toISODate(), '2026-11-20');
});
