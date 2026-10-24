// Identidade externa de um contato em um canal de mensagens.
// A identidade é sempre composta por canal + identificador do provedor.
export function normalizeIdentity(value) {
  if (value && typeof value === 'object' && value.channel && value.externalId !== undefined) {
    return { channel: String(value.channel).toLowerCase(), externalId: String(value.externalId) };
  }
  // Compatibilidade com chamadas antigas: IDs simples são IDs do Telegram.
  return telegramIdentity(value);
}

export function telegramIdentity(chatId) {
  if (chatId === undefined || chatId === null || String(chatId).length === 0) {
    throw new Error('Identificador do contato ausente.');
  }
  return { channel: 'telegram', externalId: String(chatId) };
}

export function identityKey(value) {
  const identity = normalizeIdentity(value);
  return `${identity.channel}:${identity.externalId}`;
}
