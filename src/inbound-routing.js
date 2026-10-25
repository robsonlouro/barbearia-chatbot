import { businessIdentity } from './identity.js';

function requiredText(value, field) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(field + ' deve ser um texto não vazio.');
  }
  return value.trim();
}

export function createInboundEnvelope({
  channel,
  channelAccountId,
  externalUserId,
  conversationId,
  text = '',
  attachments = [],
  receivedAt = new Date().toISOString(),
  metadata = {},
}) {
  const normalizedChannel = requiredText(channel, 'channel').toLowerCase();
  const normalizedText = typeof text === 'string' ? text : '';
  if (!Array.isArray(attachments)) throw new Error('attachments deve ser uma lista.');
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
    throw new Error('metadata deve ser um objeto.');
  }
  const timestamp = requiredText(receivedAt, 'receivedAt');
  if (Number.isNaN(Date.parse(timestamp))) throw new Error('receivedAt deve ser uma data válida.');

  return Object.freeze({
    channel: normalizedChannel,
    channelAccountId: requiredText(channelAccountId, 'channelAccountId'),
    externalUserId: requiredText(externalUserId, 'externalUserId'),
    conversationId: requiredText(conversationId, 'conversationId'),
    text: normalizedText,
    attachments: Object.freeze([...attachments]),
    receivedAt: new Date(timestamp).toISOString(),
    metadata: Object.freeze({ ...metadata }),
  });
}

export function resolveInboundContext(envelope, registry) {
  if (typeof registry?.resolve !== 'function') throw new Error('Registro de negócios inválido.');
  const businessRuntime = registry.resolve(envelope.channel, envelope.channelAccountId);
  if (!businessRuntime) return null;

  return Object.freeze({
    businessRuntime,
    identity: Object.freeze(businessIdentity(
      businessRuntime.businessId,
      envelope.channel,
      envelope.externalUserId,
    )),
  });
}
