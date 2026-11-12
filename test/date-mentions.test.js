import test from 'node:test';
import assert from 'node:assert/strict';
import { Settings, DateTime } from 'luxon';

process.env.TELEGRAM_BOT_TOKEN ||= 'test-token';
const { dateMentions, dateMentionsNote } = await import('../src/date-mentions.js');

// Quinta, 12/11/2026: o modelo disse que "a próxima sexta é dia 20/11".
const THURSDAY = DateTime.fromISO('2026-11-12T11:06:00', { zone: 'America/Sao_Paulo' }).toMillis();
test.beforeEach(() => { Settings.now = () => THURSDAY; });
test.afterEach(() => { Settings.now = () => Date.now(); });

const dates = (text) => dateMentions(text).resolved.map((item) => item.date.toISODate());

test('resolves weekday expressions inside a sentence to the coming day', () => {
  assert.deepEqual(dates('quero marcar um corte na sexta que vem'), ['2026-11-13']);
  assert.deepEqual(dates('Pode ser na próxima sexta-feira às 10?'), ['2026-11-13']);
  assert.deepEqual(dates('nesta sexta ou sábado'), ['2026-11-13', '2026-11-14']);
  assert.deepEqual(dates('amanhã de manhã'), ['2026-11-13'], 'amanhã e sexta são o mesmo dia; aparece uma vez');
  assert.deepEqual(dates('quinta que vem'), ['2026-11-19']);
});

test('flags ambiguous expressions instead of resolving them', () => {
  for (const text of ['sexta da semana que vem', 'na outra sexta', 'semana que vem pode ser', 'daqui a 15 dias']) {
    const { resolved, ambiguous } = dateMentions(text);
    assert.deepEqual(resolved, [], text);
    assert.equal(ambiguous.length, 1, text);
  }
});

test('builds a note only when the message mentions dates', () => {
  assert.equal(dateMentionsNote('10:30'), null);
  assert.equal(dateMentionsNote('sim, confirmo'), null);
  assert.match(dateMentionsNote('corte na sexta que vem'), /"na sexta que vem" = sexta-feira, 13\/11\/2026/);
  assert.match(dateMentionsNote('sexta da semana que vem'), /é ambíguo: pergunte a data exata/);
});
