import fs from 'node:fs';
import path from 'node:path';
import { supabase } from './db.js';
import { normalizeIdentity, identityKey } from './identity.js';

const directory = path.resolve('.data');
const file = path.join(directory, 'sessions.json');
fs.mkdirSync(directory, { recursive: true });

function readLocal() {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; }
}
function writeLocal(data) { fs.writeFileSync(file, JSON.stringify(data, null, 2)); }

export async function getSession(value) {
  const identity = normalizeIdentity(value);
  const key = identityKey(identity);
  if (!supabase) {
    const data = readLocal();
    // Sessões locais antigas eram indexadas diretamente pelo Telegram chat ID.
    return data[key] || (identity.channel === 'telegram' ? data[identity.externalId] : null) || { step: 'service' };
  }
  const { data, error } = await supabase
    .from('conversation_sessions')
    .select('state')
    .eq('channel', identity.channel)
    .eq('channel_user_id', identity.externalId)
    .maybeSingle();
  if (error) throw new Error(`Supabase sessions: ${error.message}`);
  return data?.state || { step: 'service' };
}

export async function saveSession(value, session) {
  const identity = normalizeIdentity(value);
  const key = identityKey(identity);
  const state = { ...session, updatedAt: new Date().toISOString() };
  if (!supabase) {
    const data = readLocal();
    data[key] = state;
    if (identity.channel === 'telegram') delete data[identity.externalId];
    writeLocal(data);
    return;
  }
  const row = {
    channel: identity.channel,
    channel_user_id: identity.externalId,
    state,
    updated_at: state.updatedAt,
    ...(identity.channel === 'telegram' ? { telegram_chat_id: identity.externalId } : {}),
  };
  const { error } = await supabase.from('conversation_sessions').upsert(row, { onConflict: 'channel,channel_user_id' });
  if (error) throw new Error(`Supabase sessions: ${error.message}`);
}

export async function clearSession(value) {
  const identity = normalizeIdentity(value);
  const key = identityKey(identity);
  if (!supabase) {
    const data = readLocal();
    delete data[key];
    if (identity.channel === 'telegram') delete data[identity.externalId];
    writeLocal(data);
    return;
  }
  const { error } = await supabase
    .from('conversation_sessions')
    .delete()
    .eq('channel', identity.channel)
    .eq('channel_user_id', identity.externalId);
  if (error) throw new Error(`Supabase sessions: ${error.message}`);
}
