import test from 'node:test';
import assert from 'node:assert/strict';
import { isExplicitConfirmation } from '../src/confirmation.js';

test('accepts clear affirmative booking confirmations', () => {
  for (const text of ['sim', 'Confirmo', 'pode marcar', 'Está certo.']) {
    assert.equal(isExplicitConfirmation(text), true, text);
  }
});

test('does not treat times or ambiguous continuations as confirmation', () => {
  for (const text of ['17', '15:43', 'sim, mas preciso alterar', 'talvez']) {
    assert.equal(isExplicitConfirmation(text), false, text);
  }
});

test('requires a previously prepared appointment before confirmation', async () => {
  const { isSafeAppointmentConfirmation } = await import('../src/confirmation.js');

  assert.equal(isSafeAppointmentConfirmation({ text: 'sim', pendingStart: null }), false);
  assert.equal(isSafeAppointmentConfirmation({ text: 'sim', pendingStart: '2026-10-26T09:00:00.000-03:00' }), true);
});

test('does not confirm a slot selected during the same user turn', async () => {
  const { isSafeAppointmentConfirmation } = await import('../src/confirmation.js');

  assert.equal(isSafeAppointmentConfirmation({
    text: 'sim',
    pendingStart: '2026-10-26T09:00:00.000-03:00',
    selectionPreparedThisTurn: true,
  }), false);
});

test('treats missing or non-text confirmations as invalid', async () => {
  const { isExplicitConfirmation } = await import('../src/confirmation.js');

  assert.equal(isExplicitConfirmation(undefined), false);
  assert.equal(isExplicitConfirmation(null), false);
});
