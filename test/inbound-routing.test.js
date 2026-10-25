import test from 'node:test';
import assert from 'node:assert/strict';
import { createBusinessRegistry } from '../src/business-registry.js';
import { createInboundEnvelope, resolveInboundContext } from '../src/inbound-routing.js';

const barber = Object.freeze({ businessId: 'barbearia-classica', configVersion: 1 });
const pizzeria = Object.freeze({ businessId: 'pizzaria-centro', configVersion: 1 });
const registry = createBusinessRegistry({
  runtimes: [barber, pizzeria],
  routeConfig: {
    version: 1,
    routes: [
      { channel: 'telegram', channelAccountId: 'bot-1', businessId: barber.businessId , businessVersion: 1},
      { channel: 'instagram', channelAccountId: 'page-2', businessId: pizzeria.businessId , businessVersion: 1},
    ],
  },
});

test('normalizes a provider-neutral inbound envelope', () => {
  const envelope = createInboundEnvelope({
    channel: ' Telegram ',
    channelAccountId: 'bot-1',
    externalUserId: ' 123 ',
    conversationId: 'chat-123',
    text: 'Olá',
    attachments: [{ type: 'image', url: 'https://example.test/image' }],
    receivedAt: '2026-10-24T12:00:00-03:00',
    metadata: { providerMessageId: 'm-1' },
  });

  assert.equal(envelope.channel, 'telegram');
  assert.equal(envelope.externalUserId, '123');
  assert.equal(envelope.receivedAt, '2026-10-24T15:00:00.000Z');
  assert.equal(Object.isFrozen(envelope), true);
  assert.equal(Object.isFrozen(envelope.attachments), true);
});

test('routes Telegram and Instagram accounts to separate business identities', () => {
  const telegram = createInboundEnvelope({
    channel: 'telegram',
    channelAccountId: 'bot-1',
    externalUserId: 'same-user',
    conversationId: 'telegram-chat',
  });
  const instagram = createInboundEnvelope({
    channel: 'instagram',
    channelAccountId: 'page-2',
    externalUserId: 'same-user',
    conversationId: 'instagram-thread',
  });

  const telegramContext = resolveInboundContext(telegram, registry);
  const instagramContext = resolveInboundContext(instagram, registry);

  assert.equal(telegramContext.businessRuntime, barber);
  assert.equal(Object.isFrozen(telegramContext.identity), true);
  assert.deepEqual(telegramContext.identity, {
    businessId: 'barbearia-classica',
    channel: 'telegram',
    externalId: 'same-user',
  });
  assert.equal(instagramContext.businessRuntime, pizzeria);
  assert.deepEqual(instagramContext.identity, {
    businessId: 'pizzaria-centro',
    channel: 'instagram',
    externalId: 'same-user',
  });
});

test('returns no context for an unregistered channel account', () => {
  const envelope = createInboundEnvelope({
    channel: 'instagram',
    channelAccountId: 'unknown-page',
    externalUserId: 'user-1',
    conversationId: 'thread-1',
  });

  assert.equal(resolveInboundContext(envelope, registry), null);
});

test('rejects incomplete or malformed inbound envelopes', () => {
  assert.throws(
    () => createInboundEnvelope({ channel: 'telegram', externalUserId: '123' }),
    /channelAccountId/,
  );
  assert.throws(
    () => createInboundEnvelope({
      channel: 'web',
      channelAccountId: 'widget-1',
      externalUserId: 'user-1',
      conversationId: 'conversation-1',
      receivedAt: 'not-a-date',
    }),
    /data válida/,
  );
});
