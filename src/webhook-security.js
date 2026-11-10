import { webhookCallback } from 'grammy';

// O Telegram aceita de 1 a 256 caracteres A-Z, a-z, 0-9, _ e - no secret_token.
// Exigimos um mínimo maior porque este segredo é a única prova de que a
// atualização veio do Telegram; comandos administrativos confiam em from.id.
export const MIN_WEBHOOK_SECRET_LENGTH = 24;
const KNOWN_PLACEHOLDERS = new Set(['gere-um-segredo-longo']);

export function validateWebhookSecret(value) {
  const secret = typeof value === 'string' ? value.trim() : '';
  if (!secret) {
    throw new Error('TELEGRAM_WEBHOOK_SECRET é obrigatório em modo webhook.');
  }
  if (KNOWN_PLACEHOLDERS.has(secret)) {
    throw new Error('TELEGRAM_WEBHOOK_SECRET ainda usa o valor de exemplo; gere um segredo aleatório.');
  }
  if (!/^[A-Za-z0-9_-]{1,256}$/.test(secret)) {
    throw new Error('TELEGRAM_WEBHOOK_SECRET aceita somente letras, números, _ e -, com até 256 caracteres.');
  }
  if (secret.length < MIN_WEBHOOK_SECRET_LENGTH) {
    throw new Error(`TELEGRAM_WEBHOOK_SECRET deve ter pelo menos ${MIN_WEBHOOK_SECRET_LENGTH} caracteres.`);
  }
  return secret;
}

// Guarda os update_id mais recentes para ignorar reentregas do Telegram.
// A memória é por processo: não cobre reinício nem múltiplas instâncias.
export function createUpdateDeduplicator({ maxSize = 1000 } = {}) {
  if (!Number.isInteger(maxSize) || maxSize < 1) throw new Error('maxSize deve ser um inteiro positivo.');
  const seen = new Set();

  function isDuplicate(updateId) {
    if (!Number.isInteger(updateId)) return false;
    if (seen.has(updateId)) return true;
    seen.add(updateId);
    // Set preserva a ordem de inserção; o primeiro item é o mais antigo.
    if (seen.size > maxSize) seen.delete(seen.values().next().value);
    return false;
  }

  return Object.freeze({ isDuplicate });
}

export function ignoreRepeatedUpdates(deduplicator = createUpdateDeduplicator()) {
  return (ctx, next) => {
    if (deduplicator.isDuplicate(ctx.update.update_id)) {
      console.warn('Atualização repetida ignorada:', ctx.update.update_id);
      return undefined;
    }
    return next();
  };
}

// Após o limite, responde 200 ao Telegram e continua processando em segundo plano;
// com o padrão "throw" do grammY, o Telegram reenviaria a mesma atualização.
export function createTelegramWebhookHandler(bot, { secret, timeoutMilliseconds = 10_000 }) {
  return webhookCallback(bot, 'http', {
    onTimeout: 'return',
    timeoutMilliseconds,
    secretToken: validateWebhookSecret(secret),
  });
}
