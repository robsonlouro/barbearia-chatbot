import { DateTime } from 'luxon';

export function createBookingService({ runtime, calendar }) {
  if (!runtime?.businessId) throw new Error('BusinessRuntime ausente.');
  for (const method of ['listBusyEvents', 'buildSlots', 'createBooking']) {
    if (typeof calendar?.[method] !== 'function') throw new Error('Adaptador de calendário inválido: ' + method);
  }

  function findServiceById(serviceId) {
    return runtime.findServiceById(serviceId);
  }

  function validateBookingDate(date) {
    if (!date?.isValid) return 'Não entendi essa data. Escolha uma data válida.';
    if (date < DateTime.now().setZone(runtime.timezone).startOf('day')) return 'Essa data já passou. Escolha outra data.';
    if (runtime.isClosedWeekday(date.weekday)) return runtime.business.messages.closedDay;
    return null;
  }

  async function getAvailableSlots({ serviceId, date }) {
    const service = findServiceById(serviceId);
    if (!service) throw new Error('Serviço não encontrado.');
    const dateError = validateBookingDate(date);
    if (dateError) throw new Error(dateError);
    const busyEvents = await calendar.listBusyEvents(date, runtime);
    const slots = calendar.buildSlots(date, service.duration, busyEvents, runtime);
    return { service, date, slots };
  }

  async function isSlotAvailable({ serviceId, start }) {
    const service = findServiceById(serviceId);
    if (!service || !start?.isValid) return false;
    const date = start.startOf('day');
    if (validateBookingDate(date)) return false;
    const busyEvents = await calendar.listBusyEvents(date, runtime);
    return calendar.buildSlots(date, service.duration, busyEvents, runtime)
      .some((slot) => slot.toISO() === start.toISO());
  }

  async function confirmBooking({ serviceId, start, customerName, chatId, idempotencyKey, customerTag = null }) {
    const service = findServiceById(serviceId);
    if (!service || !start?.isValid) {
      throw Object.assign(new Error('Serviço ou horário inválido.'), { safeToRetry: true });
    }

    let available;
    try {
      available = await isSlotAvailable({ serviceId, start });
    } catch (error) {
      const safeError = error instanceof Error ? error : new Error(String(error));
      safeError.safeToRetry = true;
      throw safeError;
    }
    if (!available) {
      throw Object.assign(
        new Error('Esse horário não está mais disponível. Consulte os horários novamente.'),
        { safeToRetry: true },
      );
    }

    // A calendar write can time out after succeeding, so its errors stay ambiguous.
    const booking = await calendar.createBooking({ service, start, customerName, chatId, idempotencyKey, customerTag }, runtime);
    return { booking, service, start };
  }

  // Agendamentos futuros do cliente, lidos da agenda (fonte da verdade) pela etiqueta.
  async function listUpcomingBookings({ customerTag, days = 90 }) {
    if (!customerTag) throw new Error('A consulta de agendamentos não está configurada.');
    if (typeof calendar.listCustomerBookings !== 'function') {
      throw new Error('O adaptador de calendário não lista agendamentos de clientes.');
    }
    const now = DateTime.now().setZone(runtime.timezone);
    const bookings = await calendar.listCustomerBookings({ customerTag, from: now, to: now.plus({ days }) }, runtime);
    return bookings
      .filter((booking) => booking.start?.isValid && booking.end > now)
      .sort((a, b) => a.start.toMillis() - b.start.toMillis())
      .map((booking) => Object.freeze({
        id: booking.id,
        start: booking.start,
        end: booking.end,
        serviceName: findServiceById(booking.serviceId)?.name || 'Agendamento',
      }));
  }

  // Cancela um agendamento do cliente; a agenda confere a etiqueta e se ainda não começou.
  async function cancelBooking({ customerTag, eventId }) {
    if (!customerTag) throw new Error('A consulta de agendamentos não está configurada.');
    if (typeof calendar.cancelCustomerBooking !== 'function') {
      throw new Error('O adaptador de calendário não cancela agendamentos de clientes.');
    }
    const cancelled = await calendar.cancelCustomerBooking({ customerTag, eventId }, runtime);
    return Object.freeze({
      id: cancelled.id,
      start: cancelled.start,
      end: cancelled.end,
      serviceName: findServiceById(cancelled.serviceId)?.name || 'Agendamento',
    });
  }

  return Object.freeze({ findServiceById, validateBookingDate, getAvailableSlots, isSlotAvailable, confirmBooking, listUpcomingBookings, cancelBooking });
}
