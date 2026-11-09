import { config } from './config.js';
import { businessIdentity } from './identity.js';
import { customerTag } from './customer-tag.js';

// Produção atende um único negócio pelo Telegram. A etiqueta usa a mesma identidade
// da branch de refatoração, para que os eventos continuem encontrados após a migração.
export const PRODUCTION_BUSINESS_ID = 'barbearia-classica';

export function telegramCustomerTag(chatId) {
  return customerTag(businessIdentity(PRODUCTION_BUSINESS_ID, 'telegram', chatId), config.customerTagSecret);
}
