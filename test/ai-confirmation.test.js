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
