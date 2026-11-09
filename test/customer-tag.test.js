import test from 'node:test';
import assert from 'node:assert/strict';
import { customerTag } from '../src/customer-tag.js';
import { businessIdentity } from '../src/identity.js';

const SECRET = 'chave_de_teste_para_etiquetas_0123456789';
const identity = businessIdentity('barbearia-classica', 'telegram', '123456789');

test('derives a stable 64-hex tag that does not contain the contact id', () => {
  const tag = customerTag(identity, SECRET);
  assert.match(tag, /^[0-9a-f]{64}$/);
  assert.equal(customerTag(identity, SECRET), tag);
  assert.equal(tag.includes('123456789'), false);
});

test('changes with business, channel, contact and secret', () => {
  const base = customerTag(identity, SECRET);
  assert.notEqual(customerTag(businessIdentity('pizzaria', 'telegram', '123456789'), SECRET), base);
  assert.notEqual(customerTag(businessIdentity('barbearia-classica', 'instagram', '123456789'), SECRET), base);
  assert.notEqual(customerTag(businessIdentity('barbearia-classica', 'telegram', '123456780'), SECRET), base);
  assert.notEqual(customerTag(identity, `${SECRET}x`), base);
});

test('is disabled without a long enough secret and requires a business scope', () => {
  assert.equal(customerTag(identity, ''), null);
  assert.equal(customerTag(identity, 'curta'), null);
  assert.throws(() => customerTag({ channel: 'telegram', externalId: '1' }, SECRET), /negócio/);
});
