const tableName = 'business_action_approvals';
const selectedColumns = [
  'approval_id',
  'business_id',
  'config_version',
  'channel',
  'channel_user_id',
  'capability',
  'payload',
  'summary',
  'status',
  'created_at',
  'claimed_by',
  'claimed_at',
  'reviewed_by',
  'reviewed_at',
  'result',
  'last_failure',
].join(',');

function toRecord(row) {
  if (!row) return null;
  return {
    approvalId: row.approval_id,
    businessId: row.business_id,
    configVersion: row.config_version,
    channel: row.channel,
    externalId: row.channel_user_id,
    capability: row.capability,
    payload: row.payload,
    summary: row.summary,
    status: row.status,
    createdAt: row.created_at,
    claimedBy: row.claimed_by,
    claimedAt: row.claimed_at,
    reviewedBy: row.reviewed_by,
    reviewedAt: row.reviewed_at,
    result: row.result,
    lastFailure: row.last_failure,
  };
}

function requireMutation(data, error, action, approvalId) {
  if (error) throw new Error(`Supabase approvals (${action}): ${error.message}`);
  if (!data) throw new Error(`Aprovação ${approvalId} não está no estado esperado para ${action}.`);
}

export function createSupabaseApprovalRepository(client, businessId, now = () => new Date()) {
  if (typeof client?.from !== 'function') throw new Error('Cliente Supabase inválido.');
  if (typeof businessId !== 'string' || businessId.trim() === '') {
    throw new Error('businessId é obrigatório no repositório de aprovações.');
  }
  const scopedBusinessId = businessId.trim();

  async function create(record) {
    if (record.businessId !== scopedBusinessId) {
      throw new Error('A aprovação pertence a outro negócio.');
    }
    const row = {
      approval_id: record.approvalId,
      business_id: scopedBusinessId,
      config_version: record.configVersion,
      channel: record.channel,
      channel_user_id: record.externalId,
      capability: record.capability,
      payload: record.payload,
      summary: record.summary,
      status: 'pending',
      created_at: record.createdAt,
    };
    const { error } = await client.from(tableName).insert(row);
    if (error) throw new Error(`Supabase approvals (create): ${error.message}`);
  }

  async function get(approvalId) {
    const { data, error } = await client
      .from(tableName)
      .select(selectedColumns)
      .eq('business_id', scopedBusinessId)
      .eq('approval_id', approvalId)
      .maybeSingle();
    if (error) throw new Error(`Supabase approvals (get): ${error.message}`);
    return toRecord(data);
  }

  async function claimPending(approvalId, approverId) {
    const { data, error } = await client
      .from(tableName)
      .update({
        status: 'processing',
        claimed_by: String(approverId),
        claimed_at: now().toISOString(),
      })
      .eq('business_id', scopedBusinessId)
      .eq('approval_id', approvalId)
      .eq('status', 'pending')
      .select(selectedColumns)
      .maybeSingle();
    if (error) throw new Error(`Supabase approvals (claim): ${error.message}`);
    return toRecord(data);
  }

  async function complete(approvalId, outcome) {
    if (!['approved', 'rejected', 'stale'].includes(outcome?.status)) {
      throw new Error('Resultado final da aprovação inválido.');
    }
    const patch = {
      status: outcome.status,
      reviewed_by: outcome.reviewedBy || null,
      reviewed_at: outcome.reviewedAt || now().toISOString(),
      result: outcome.result ?? null,
      last_failure: null,
    };
    const { data, error } = await client
      .from(tableName)
      .update(patch)
      .eq('business_id', scopedBusinessId)
      .eq('approval_id', approvalId)
      .eq('status', 'processing')
      .select('approval_id')
      .maybeSingle();
    requireMutation(data, error, 'complete', approvalId);
  }

  async function release(approvalId, failure) {
    const { data, error } = await client
      .from(tableName)
      .update({
        status: 'pending',
        claimed_by: null,
        claimed_at: null,
        last_failure: failure,
      })
      .eq('business_id', scopedBusinessId)
      .eq('approval_id', approvalId)
      .eq('status', 'processing')
      .select('approval_id')
      .maybeSingle();
    requireMutation(data, error, 'release', approvalId);
  }

  async function cancelPending(approvalId, identity) {
    if (identity?.businessId !== scopedBusinessId ||
        typeof identity?.channel !== 'string' ||
        typeof identity?.externalId !== 'string') {
      throw new Error('Identidade do solicitante inválida para cancelar aprovação.');
    }
    const { data, error } = await client
      .from(tableName)
      .update({
        status: 'cancelled',
        reviewed_by: 'customer',
        reviewed_at: now().toISOString(),
      })
      .eq('business_id', scopedBusinessId)
      .eq('approval_id', approvalId)
      .eq('channel', identity.channel)
      .eq('channel_user_id', identity.externalId)
      .eq('status', 'pending')
      .select('approval_id')
      .maybeSingle();
    if (error) throw new Error(`Supabase approvals (cancel): ${error.message}`);
    return Boolean(data);
  }

  async function failNotification(approvalId, info) {
    const { data, error } = await client
      .from(tableName)
      .update({
        status: 'notification_failed',
        last_failure: info,
      })
      .eq('business_id', scopedBusinessId)
      .eq('approval_id', approvalId)
      .eq('status', 'pending')
      .select('approval_id')
      .maybeSingle();
    requireMutation(data, error, 'failNotification', approvalId);
  }

  return Object.freeze({ create, get, claimPending, complete, release, failNotification, cancelPending });
}
