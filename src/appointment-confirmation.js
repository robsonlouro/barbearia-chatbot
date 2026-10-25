import { formatDate, formatTime } from './date.js';
import { normalizeIdentity } from './identity.js';

export function createAppointmentConfirmationService({ runtime, bookingService, humanApprovalService = null, approvalAvailable = true }) {
  if (!runtime?.businessId) throw new Error('BusinessRuntime ausente.');
  if (typeof bookingService?.confirmBooking !== 'function') {
    throw new Error('Serviço de agendamento inválido: confirmBooking.');
  }

  async function confirm({ identity: identityValue, serviceId, start, customerName, onPending }) {
    const identity = normalizeIdentity(identityValue);
    if (identity.businessId !== runtime.businessId) {
      throw new Error('A identidade pertence a outro negócio.');
    }
    const service = runtime.findServiceById(serviceId);
    if (!service || !start?.isValid) return { status: 'invalid_request' };

    const needsStaffApproval = runtime.business.policies.staffApprovalCapabilities.includes('appointment.confirm');
    if (!needsStaffApproval) {
      const booking = await bookingService.confirmBooking({
        serviceId: service.id,
        start,
        customerName: customerName || 'Cliente',
        chatId: identity.externalId,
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
