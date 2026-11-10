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
