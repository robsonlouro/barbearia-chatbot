import fs from 'node:fs';
import path from 'node:path';
import { supabase } from './db.js';

const directory = path.resolve('.data');
const file = path.join(directory, 'sessions.json');
fs.mkdirSync(directory, { recursive: true });

function readLocal() {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; }
}
function writeLocal(data) { fs.writeFileSync(file, JSON.stringify(data, null, 2)); }

export async function getSession(chatId) {
  if (!supabase) return readLocal()[String(chatId)] || { step: 'service' };
  const { data, error } = await supabase.from('conversation_sessions').select('state').eq('telegram_chat_id', String(chatId)).maybeSingle();
  if (error) throw new Error(`Supabase sessions: ${error.message}`);
  return data?.state || { step: 'service' };
}

export async function saveSession(chatId, session) {
  const state = { ...session, updatedAt: new Date().toISOString() };
  if (!supabase) {
    const data = readLocal(); data[String(chatId)] = state; writeLocal(data); return;
  }
  const { error } = await supabase.from('conversation_sessions').upsert({
    telegram_chat_id: String(chatId),
    state,
    updated_at: state.updatedAt,
  }, { onConflict: 'telegram_chat_id' });
  if (error) throw new Error(`Supabase sessions: ${error.message}`);
}

export async function clearSession(chatId) {
  if (!supabase) {
    const data = readLocal(); delete data[String(chatId)]; writeLocal(data); return;
  }
  const { error } = await supabase.from('conversation_sessions').delete().eq('telegram_chat_id', String(chatId));
  if (error) throw new Error(`Supabase sessions: ${error.message}`);
}
