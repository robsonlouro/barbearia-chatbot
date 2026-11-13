import { formatDate, formatTime } from './date.js';
import { normalizeIdentity, identityKey } from './identity.js';

// Compartilhado pelo fluxo guiado e pela IA: as duas rotas passam por confirm().
// A trava é por processo; não substitui a chave idempotente entre instâncias.
const sharedInFlight = new Set();

export function createAppointmentConfirmationService({
  runtime,
  bookingService,
  humanApprovalService = null,
  approvalAvailable = true,
  calendarSupportsIdempotency = true,
  inFlight = sharedInFlight,
}) {
  if (!runtime?.businessId) throw new Error('BusinessRuntime ausente.');
  if (typeof bookingService?.confirmBooking !== 'function') {
    throw new Error('Serviço de agendamento inválido: confirmBooking.');
  }

  async function confirm({ identity: identityValue, serviceId, start, customerName, idempotencyKey, customerTag = null, onPending }) {
    const identity = normalizeIdentity(identityValue);
    if (identity.businessId !== runtime.businessId) {
      throw new Error('A identidade pertence a outro negócio.');
    }
    const service = runtime.findServiceById(serviceId);
    if (!service || !start?.isValid) return { status: 'invalid_request' };

    // Dois toques em "Confirmar" ou duas mensagens "sim" seguidas não executam em paralelo.
    const lockKey = identityKey(identity);
    if (inFlight.has(lockKey)) return { status: 'in_progress' };
    inFlight.add(lockKey);
    try {
      return await confirmOnce({ identity, service, start, customerName, idempotencyKey, customerTag, onPending });
    } finally {
      inFlight.delete(lockKey);
    }
  }

  async function confirmOnce({ identity, service, start, customerName, idempotencyKey, customerTag, onPending }) {
    const needsStaffApproval = runtime.business.policies.staffApprovalCapabilities.includes('appointment.confirm');
    if (!needsStaffApproval) {
      const booking = await bookingService.confirmBooking({
        serviceId: service.id,
        start,
        customerName: customerName || 'Cliente',
        chatId: identity.externalId,
        customerTag,
        // Um adaptador que não honra a chave rejeitaria a reserva; nesse caso, não a envie.
        ...(calendarSupportsIdempotency && idempotencyKey ? { idempotencyKey } : {}),
      });
      return { status: 'confirmed', booking };
    }

    // Não faça fallback para agendamento direto quando a política pede aprovação.
    if (!humanApprovalService || !approvalAvailable) return { status: 'approval_unavailable' };

    const request = await humanApprovalService.request({
      identity,
      capability: 'appointment.confirm',
      payload: {
        serviceId: service.id,
        start: start.toISO(),
        customerName: customerName || 'Cliente',
      },
      summary: `${customerName || 'Cliente'} — ${service.name} — ${formatDate(start, runtime)} às ${formatTime(start)} — ${runtime.formatCurrency(service.price)}`,
      onPending,
    });
    return request;
  }

  return Object.freeze({ confirm });
}
