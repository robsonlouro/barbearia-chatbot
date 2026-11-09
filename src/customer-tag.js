import { createHmac } from 'node:crypto';
import { normalizeIdentity } from './identity.js';

// Etiqueta gravada nas propriedades privadas do evento da agenda para encontrar
// os agendamentos de um cliente sem expor o ID do canal. É um HMAC: sem a chave,
// não dá para derivar o ID nem gerar a etiqueta de outro cliente. A chave não pode
// mudar, senão os eventos já marcados deixam de ser encontrados.
export const MIN_CUSTOMER_TAG_SECRET_LENGTH = 24;

export function customerTag(identityValue, secret) {
  if (typeof secret !== 'string' || secret.trim().length < MIN_CUSTOMER_TAG_SECRET_LENGTH) return null;
  const identity = normalizeIdentity(identityValue);
  if (!identity.businessId) throw new Error('A etiqueta do cliente exige identidade com negócio.');
  return createHmac('sha256', secret.trim())
    .update(`${identity.businessId}\n${identity.channel}\n${identity.externalId}`)
    .digest('hex');
}
