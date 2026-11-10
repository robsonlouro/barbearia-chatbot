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

test('accepts confirmations with punctuation, emoji and courtesy words', () => {
  for (const text of ['Sim!', 'sim, pode marcar', 'Ok, confirmo.', 'tá certo', 'sim por favor', 'pode marcar, obrigado 👍', 'S']) {
    assert.equal(isExplicitConfirmation(text), true, text);
  }
});

test('rejects messages that start with a confirmation but change or question it', () => {
  for (const text of [
    'sim mas prefiro às 15h',
    'ok, mas quero outro serviço',
    'pode ser às 17?',
    'sim 17',
    'confirmo amanhã às 10',
    'por favor',
    'obrigado',
    'não',
    'sim não',
  ]) {
    assert.equal(isExplicitConfirmation(text), false, text);
  }
});

test('accepts everyday affirmative answers seen with real customers', () => {
  for (const text of ['pode sim', 'Pode', 'claro', 'Claro que sim!', 'isso mesmo', 'perfeito, pode marcar', 'fechado 👍', 'beleza', 'com certeza', 'confirma']) {
    assert.equal(isExplicitConfirmation(text), true, text);
  }
});

test('treats any question as not confirming', () => {
  for (const text of ['está certo?', 'pode sim?', 'confirma?', 'ok? quanto fica?']) {
    assert.equal(isExplicitConfirmation(text), false, text);
  }
});

test('accepts explicit answers to a cancellation question and nothing else', async () => {
  const { isExplicitCancellation, isExplicitConfirmation } = await import('../src/confirmation.js');
  for (const text of ['sim', 'pode cancelar', 'confirmo, pode cancelar', 'eu quero cancelar', 'Cancela!', 'sim, desmarca por favor']) {
    assert.equal(isExplicitCancellation(text), true, text);
  }
  for (const text of ['quero cancelar a sobrancelha', 'pode cancelar?', 'não', 'cancela a barba e marca outro', 'por favor']) {
    assert.equal(isExplicitCancellation(text), false, text);
  }
  // "pode cancelar" nunca confirma um agendamento novo.
  assert.equal(isExplicitConfirmation('pode cancelar'), false);
});

test('recognizes a clear refusal to cancel', async () => {
  const { isExplicitKeep, isExplicitCancellation } = await import('../src/confirmation.js');
  for (const text of ['não', 'Não, pode manter', 'manter', 'deixa quieto', 'não quero cancelar', 'esquece']) {
    assert.equal(isExplicitKeep(text), true, text);
    assert.equal(isExplicitCancellation(text), false, text);
  }
  for (const text of ['não sei', 'manter?', 'sim']) assert.equal(isExplicitKeep(text), false, text);
});
