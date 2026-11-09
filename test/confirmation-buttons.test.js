import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { confirmationKeyboard, CONFIRM_CALLBACK_PATTERN, pendingProposal, isCurrentProposal } from '../src/confirmation-buttons.js';

const KEY = randomUUID();
const START = '2026-11-11T09:00:00.000-03:00';

test('builds confirm and change buttons carrying the proposal key within Telegram limits', () => {
  const [[confirm, change]] = confirmationKeyboard(KEY).inline_keyboard;

  assert.equal(confirm.text, 'Confirmar agendamento');
  assert.equal(confirm.callback_data, `confirm:yes:${KEY}`);
  assert.ok(Buffer.byteLength(confirm.callback_data) <= 64);
  assert.equal(change.callback_data, 'confirm:no');
  assert.throws(() => confirmationKeyboard(''), /confirmationKey/);
});

test('reads the key from a confirm button and leaves legacy buttons without key', () => {
  assert.equal(`confirm:yes:${KEY}`.match(CONFIRM_CALLBACK_PATTERN)[1], KEY);
  assert.equal('confirm:yes'.match(CONFIRM_CALLBACK_PATTERN)[1], undefined);
  assert.equal('confirm:no'.match(CONFIRM_CALLBACK_PATTERN), null);
});

test('finds the pending proposal from the guided flow and from the AI flow', () => {
  assert.deepEqual(
    pendingProposal({ step: 'confirm', start: START, confirmationKey: KEY, serviceId: 'corte' }),
    { start: START, confirmationKey: KEY, serviceId: 'corte' },
  );
  assert.equal(pendingProposal({ step: 'confirm', pendingStart: START, confirmationKey: KEY, serviceId: 'barba' }).start, START);
});

test('has no proposal before the summary, without a key or while staff review is pending', () => {
  assert.equal(pendingProposal({ step: 'slot', start: START, confirmationKey: KEY }), null);
  assert.equal(pendingProposal({ step: 'confirm', start: START }), null);
  assert.equal(pendingProposal({ step: 'confirm', start: START, confirmationKey: KEY, pendingApprovalId: 'a1' }), null);
  assert.equal(pendingProposal(undefined), null);
});

test('only the button of the current summary confirms', () => {
  const session = { step: 'confirm', start: START, confirmationKey: KEY, serviceId: 'corte' };

  assert.equal(isCurrentProposal(session, KEY), true);
  assert.equal(isCurrentProposal(session, randomUUID()), false, 'botão de um resumo antigo');
  assert.equal(isCurrentProposal(session, undefined), false, 'botão antigo sem chave');
  assert.equal(isCurrentProposal({ step: 'service' }, KEY), false, 'agendamento já concluído');
});
