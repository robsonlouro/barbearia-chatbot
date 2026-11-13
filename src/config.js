import 'dotenv/config';
import { BUSINESS } from './business.js';

const required = (name) => {
  const value = process.env[name];
  if (!value) throw new Error(`Variável obrigatória ausente: ${name}`);
  return value;
};

export const config = {
  telegramToken: required('TELEGRAM_BOT_TOKEN'),
  openaiApiKey: process.env.OPENAI_API_KEY || '',
  openaiModel: process.env.OPENAI_MODEL || 'gpt-4o-mini',
  supabaseUrl: process.env.SUPABASE_URL || '',
  supabaseServiceKey: process.env.SUPABASE_SERVICE_ROLE_KEY || '',
  appsScriptUrl: process.env.GOOGLE_APPS_SCRIPT_URL || '',
  appsScriptSecret: process.env.GOOGLE_APPS_SCRIPT_SECRET || '',
  calendarId: process.env.GOOGLE_CALENDAR_ID || 'primary',
  serviceAccountJson: process.env.GOOGLE_SERVICE_ACCOUNT_JSON || '',
  timezone: process.env.TIMEZONE || BUSINESS.timezone,
  businessName: process.env.BUSINESS_NAME || BUSINESS.displayName,
  openingTime: process.env.OPENING_TIME || BUSINESS.schedule.openingTime,
  closingTime: process.env.CLOSING_TIME || BUSINESS.schedule.closingTime,
  slotInterval: Number(process.env.SLOT_INTERVAL_MINUTES || BUSINESS.schedule.slotIntervalMinutes),
  handoffAdminIds: (process.env.TELEGRAM_HANDOFF_ADMIN_IDS || '').split(',').map((id) => id.trim()).filter(Boolean),
  telegramApprovalAdminIds: (process.env.TELEGRAM_APPROVAL_ADMIN_IDS || '').split(',').map((id) => id.trim()).filter(Boolean),
  appsScriptIdempotencyEnabled: process.env.GOOGLE_APPS_SCRIPT_IDEMPOTENCY_ENABLED === 'true',
  // Chave do HMAC que liga eventos da agenda ao cliente; não pode mudar depois de usada.
  customerTagSecret: process.env.CUSTOMER_TAG_SECRET || '',
};
