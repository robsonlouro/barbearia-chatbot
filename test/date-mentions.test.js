import test from 'node:test';
import assert from 'node:assert/strict';
import { DateTime } from 'luxon';
import { dateMentions, dateMentionsNote } from '../src/date-mentions.js';
import { defaultBusinessRuntime as runtime } from '../src/business.js';

// Quinta, 12/11/2026: o modelo disse que "a próxima sexta é dia 20/11".
const thursday = { now: DateTime.fromISO('2026-11-12T11:06', { zone: runtime.timezone }) };
const dates = (text) => dateMentions(text, runtime, thursday).resolved.map((item) => item.date.toISODate());

test('resolves weekday expressions inside a sentence to the coming day', () => {
  assert.deepEqual(dates('quero marcar um corte na sexta que vem'), ['2026-11-13']);
  assert.deepEqual(dates('Pode ser na próxima sexta-feira às 10?'), ['2026-11-13']);
  assert.deepEqual(dates('nesta sexta ou sábado'), ['2026-11-13', '2026-11-14']);
  assert.deepEqual(dates('amanhã de manhã'), ['2026-11-13']);
  assert.deepEqual(dates('quinta que vem'), ['2026-11-19']);
});

test('flags ambiguous expressions instead of resolving them', () => {
  for (const text of ['sexta da semana que vem', 'na outra sexta', 'semana que vem pode ser', 'daqui a 15 dias']) {
    const { resolved, ambiguous } = dateMentions(text, runtime, thursday);
    assert.deepEqual(resolved, [], text);
    assert.equal(ambiguous.length, 1, text);
  }
});

test('builds a note only when the message mentions dates', () => {
  assert.equal(dateMentionsNote('10:30', runtime, thursday), null);
  assert.equal(dateMentionsNote('sim, confirmo', runtime, thursday), null);
  assert.match(dateMentionsNote('corte na sexta que vem', runtime, thursday), /"na sexta que vem" = sexta-feira, 13\/11\/2026/);
  assert.match(dateMentionsNote('sexta da semana que vem', runtime, thursday), /é ambíguo: pergunte a data exata/);
});
