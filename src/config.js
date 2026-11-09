import 'dotenv/config';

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
  // Chave do HMAC que liga eventos da agenda ao cliente; não pode mudar depois de usada.
  customerTagSecret: process.env.CUSTOMER_TAG_SECRET || '',
  timezone: process.env.TIMEZONE || 'America/Sao_Paulo',
  businessName: process.env.BUSINESS_NAME || 'Barbearia Clássica',
  openingTime: process.env.OPENING_TIME || '09:00',
  closingTime: process.env.CLOSING_TIME || '19:00',
  slotInterval: Number(process.env.SLOT_INTERVAL_MINUTES || 30),
};
