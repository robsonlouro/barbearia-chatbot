import { randomUUID } from 'node:crypto';
import { normalizeIdentity } from './identity.js';

function requireText(value, field) {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${field} deve ser um texto não vazio.`);
  return value.trim();
}

function isoNow(now) {
  const value = now();
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) throw new Error('now deve retornar uma data válida.');
  return value.toISOString();
}

const repositoryMethods = ['create', 'get', 'claimPending', 'complete', 'release', 'failNotification', 'cancelPending'];

export function createHumanApprovalService({
  runtime,
  repository,
  authorizedApproverIds,
  notifyApprovers,
  executors,
  idFactory = randomUUID,
  now = () => new Date(),
}) {
  if (!runtime?.businessId) throw new Error('BusinessRuntime ausente.');
  for (const method of repositoryMethods) {
    if (typeof repository?.[method] !== 'function') {
      throw new Error(`Repositório de aprovação inválido: ${method}.`);
    }
  }
  if (!Array.isArray(authorizedApproverIds) || authorizedApproverIds.length === 0) {
    throw new Error('É necessário configurar ao menos um aprovador autorizado.');
  }
  if (typeof notifyApprovers !== 'function') throw new Error('notifyApprovers deve ser uma função.');
  if (typeof executors !== 'object' || executors === null || Array.isArray(executors)) {
    throw new Error('executors deve ser um mapa de capacidades.');
  }
  if (typeof idFactory !== 'function') throw new Error('idFactory deve ser uma função.');

  const approvers = new Set(authorizedApproverIds.map((id) => String(id).trim()).filter(Boolean));
  if (approvers.size === 0) throw new Error('É necessário configurar ao menos um aprovador autorizado.');

  async function request({ identity: identityValue, capability, payload, summary, onPending }) {
    const identity = normalizeIdentity(identityValue);
    if (!identity.businessId || identity.businessId !== runtime.businessId) {
      throw new Error('A solicitação de aprovação pertence a outro negócio ou não tem escopo.');
    }
    const capabilityName = requireText(capability, 'capability');
    if (!runtime.capabilities.includes(capabilityName) ||
        !runtime.business.policies.staffApprovalCapabilities.includes(capabilityName)) {
      throw new Error('Esta capacidade não exige aprovação humana na configuração ativa.');
    }
    if (typeof executors[capabilityName] !== 'function') {
      throw new Error('Não há executor registrado para a capacidade aprovada.');
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error('payload deve ser um objeto.');
    }

    const approvalId = requireText(idFactory(), 'approvalId');
    const record = Object.freeze({
      approvalId,
      businessId: runtime.businessId,
      configVersion: runtime.configVersion,
      channel: identity.channel,
      externalId: identity.externalId,
      capability: capabilityName,
      payload: structuredClone(payload),
      summary: requireText(summary, 'summary'),
      status: 'pending',
      createdAt: isoNow(now),
    });
    if (onPending !== undefined && typeof onPending !== 'function') {
      throw new Error('onPending deve ser uma função.');
    }
    await repository.create(record);
    if (onPending) {
      try {
        await onPending({ approvalId });
      } catch (error) {
        await repository.failNotification(approvalId, {
          failedAt: isoNow(now),
          error: error?.message || 'Falha ao salvar o estado da conversa.',
        });
        return { status: 'notification_failed', approvalId };
      }
    }

    let delivered = 0;
    try {
      delivered = await notifyApprovers({
        approvalId,
        businessId: record.businessId,
        capability: record.capability,
        summary: record.summary,
      });
    } catch {
      delivered = 0;
    }
    if (!Number.isInteger(delivered) || delivered < 1) {
      await repository.failNotification(approvalId, { failedAt: isoNow(now) });
      return { status: 'notification_failed', approvalId };
    }
    return { status: 'pending', approvalId };
  }

  async function cancel({ approvalId: approvalIdValue, identity: identityValue }) {
    const approvalId = requireText(approvalIdValue, 'approvalId');
    const identity = normalizeIdentity(identityValue);
    if (!identity.businessId || identity.businessId !== runtime.businessId) {
      return { status: 'not_found' };
    }
    const record = await repository.get(approvalId);
    if (!record ||
        record.businessId !== identity.businessId ||
        record.channel !== identity.channel ||
        record.externalId !== identity.externalId) {
      return { status: 'not_found' };
    }
    if (record.status !== 'pending') return { status: 'cannot_cancel' };
    const cancelled = await repository.cancelPending(approvalId, identity);
    return cancelled ? { status: 'cancelled', approvalId } : { status: 'cannot_cancel' };
  }

  async function review({ approvalId: approvalIdValue, approverId: approverIdValue, decision }) {
    const approvalId = requireText(approvalIdValue, 'approvalId');
    const approverId = String(approverIdValue ?? '').trim();
    if (!approvers.has(approverId)) return { status: 'unauthorized' };
    if (!['approve', 'reject'].includes(decision)) throw new Error('decision deve ser approve ou reject.');

    // claimPending must atomically move pending -> processing to prevent concurrent approvals.
    const record = await repository.claimPending(approvalId, approverId);
    if (!record) return { status: 'not_pending' };
    if (record.businessId !== runtime.businessId ||
        record.configVersion !== runtime.configVersion ||
        !runtime.capabilities.includes(record.capability) ||
        !runtime.business.policies.staffApprovalCapabilities.includes(record.capability)) {
      await repository.complete(approvalId, {
        status: 'stale',
        reviewedBy: approverId,
        reviewedAt: isoNow(now),
      });
      return { status: 'stale' };
    }
    if (decision === 'reject') {
      await repository.complete(approvalId, {
        status: 'rejected',
        reviewedBy: approverId,
        reviewedAt: isoNow(now),
      });
      return { status: 'rejected' };
    }

    let result;
    try {
      result = await executors[record.capability](structuredClone(record.payload), {
        approvalId,
        idempotencyKey: approvalId,
        businessId: record.businessId,
        configVersion: record.configVersion,
        identity: Object.freeze({
          businessId: record.businessId,
          channel: record.channel,
          externalId: record.externalId,
        }),
      });
      if (result === undefined || result === null) throw new Error('O executor não retornou um resultado válido.');
    } catch (error) {
      // Só é seguro liberar retry se o executor provar que nenhum efeito externo ocorreu.
      // Erros de timeout/rede são ambíguos: o fornecedor pode ter concluído a ação.
      if (error?.safeToRetry !== true) {
        return { status: 'execution_uncertain', approvalId };
      }
      await repository.release(approvalId, {
        failedAt: isoNow(now),
        error: error?.message || 'O executor confirmou que a ação não foi executada.',
      });
      return { status: 'execution_failed', approvalId };
    }

    // Não liberar para retry se a ação externa pode ter sido concluída e apenas o
    // registro do resultado falhou. O estado "processing" exige reconciliação manual.
    try {
      await repository.complete(approvalId, {
        status: 'approved',
        reviewedBy: approverId,
        reviewedAt: isoNow(now),
        result,
      });
    } catch {
      return { status: 'completion_failed', approvalId };
    }
    return { status: 'approved', approvalId, result };
  }

  return Object.freeze({ request, cancel, review });
}
