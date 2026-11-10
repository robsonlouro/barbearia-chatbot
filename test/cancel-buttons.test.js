import test from 'node:test';
import assert from 'node:assert/strict';
import { DateTime } from 'luxon';
import { cancelListKeyboard, cancelConfirmKeyboard, cancellationErrorMessage, CANCEL_ASK_PATTERN, CANCEL_YES_PATTERN, CANCEL_KEEP } from '../src/cancel-buttons.js';

// IDs do Apps Script têm o formato do iCalUID.
const ID = 's2e9llrcf0t58lefhvt8d3bojg@google.com';
const booking = { id: ID, serviceName: 'Sobrancelha', start: DateTime.fromISO('2026-11-10T18:00:00', { zone: 'America/Sao_Paulo' }) };

test('lists one cancel button per booking within Telegram limits', () => {
  const rows = cancelListKeyboard([booking, { ...booking, id: 'outro', serviceName: 'Barba' }]).inline_keyboard;
  assert.equal(rows.length, 2);
  assert.equal(rows[0][0].text, 'Cancelar Sobrancelha · 10/11 18:00');
  assert.equal(rows[0][0].callback_data.match(CANCEL_ASK_PATTERN)[1], ID);
  assert.ok(rows.every(([button]) => Buffer.byteLength(button.callback_data) <= 64));
});

test('skips bookings whose id does not fit and returns null without buttons', () => {
  assert.equal(cancelListKeyboard([{ ...booking, id: 'x'.repeat(60) }]), null);
  assert.equal(cancelListKeyboard([]), null);
});

test('asks for a second, explicit tap before cancelling', () => {
  const [[yes, keep]] = cancelConfirmKeyboard(ID).inline_keyboard;
  assert.equal(yes.text, 'Sim, cancelar');
  assert.equal(yes.callback_data.match(CANCEL_YES_PATTERN)[1], ID);
  assert.equal(keep.callback_data, CANCEL_KEEP);
  assert.throws(() => cancelConfirmKeyboard(''), /eventId/);
  assert.throws(() => cancelConfirmKeyboard('x'.repeat(60)), /eventId/);
});

test('explains why a cancellation was refused', () => {
  assert.match(cancellationErrorMessage('already_started'), /já começou/);
  assert.match(cancellationErrorMessage('not_found'), /Não encontrei/);
});
