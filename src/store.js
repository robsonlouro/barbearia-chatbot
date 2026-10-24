import fs from 'node:fs';
import path from 'node:path';
import { supabase } from './db.js';
import { BUSINESS } from './business.js';
import { businessIdentity, normalizeIdentity, identityKey } from './identity.js';

const directory = path.resolve('.data');
const file = path.join(directory, 'sessions.json');
fs.mkdirSync(directory, { recursive: true });

function readLocal() {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; }
}
function writeLocal(data) { fs.writeFileSync(file, JSON.stringify(data, null, 2)); }

function scopedIdentity(value) {
  const identity = normalizeIdentity(value);
  return identity.businessId
    ? identity
    : businessIdentity(BUSINESS.id, identity.channel, identity.externalId);
}

function legacyLocalKeys(identity) {
  if (identity.businessId !== 'barbearia-classica') return [];
  const legacy = [`${identity.channel}:${identity.externalId}`];
  // Historical local Telegram sessions were also stored under the raw chat ID.
  if (identity.channel === 'telegram') legacy.push(identity.externalId);
  return legacy;
}

export async function getSession(value) {
  const identity = scopedIdentity(value);
  const key = identityKey(identity);
  if (!supabase) {
    const data = readLocal();
    const legacySession = legacyLocalKeys(identity).map((legacyKey) => data[legacyKey]).find(Boolean);
    return data[key] || legacySession || { step: 'service', businessId: identity.businessId };
  }
  const { data, error } = await supabase
    .from('conversation_sessions')
    .select('state')
    .eq('business_id', identity.businessId)
    .eq('channel', identity.channel)
    .eq('channel_user_id', identity.externalId)
    .maybeSingle();
  if (error) throw new Error(`Supabase sessions: ${error.message}`);
  return data?.state || { step: 'service', businessId: identity.businessId };
}

export async function saveSession(value, session) {
  const identity = scopedIdentity(value);
  const key = identityKey(identity);
  const state = { ...session, businessId: identity.businessId, updatedAt: new Date().toISOString() };
  if (!supabase) {
    const data = readLocal();
    data[key] = state;
    for (const legacyKey of legacyLocalKeys(identity)) delete data[legacyKey];
    writeLocal(data);
    return;
  }
  const row = {
    business_id: identity.businessId,
    channel: identity.channel,
    channel_user_id: identity.externalId,
    state,
    updated_at: state.updatedAt,
    ...(identity.channel === 'telegram' ? { telegram_chat_id: identity.externalId } : {}),
  };
  const { error } = await supabase.from('conversation_sessions').upsert(row, {
    onConflict: 'business_id,channel,channel_user_id',
  });
  if (error) throw new Error(`Supabase sessions: ${error.message}`);
}

export async function clearSession(value) {
  const identity = scopedIdentity(value);
  const key = identityKey(identity);
  if (!supabase) {
    const data = readLocal();
    delete data[key];
    for (const legacyKey of legacyLocalKeys(identity)) delete data[legacyKey];
    writeLocal(data);
    return;
  }
  const { error } = await supabase
    .from('conversation_sessions')
    .delete()
    .eq('business_id', identity.businessId)
    .eq('channel', identity.channel)
    .eq('channel_user_id', identity.externalId);
  if (error) throw new Error(`Supabase sessions: ${error.message}`);
}
