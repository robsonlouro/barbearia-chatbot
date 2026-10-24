import { DateTime } from 'luxon';
import { config } from './config.js';
import { SERVICES } from './services.js';
import { BUSINESS } from './business.js';
import { listBusyEvents, buildSlots, createBooking } from './calendar.js';

export function findServiceById(serviceId) {
  return SERVICES.find((service) => service.id === serviceId) || null;
}

export function validateBookingDate(date) {
  if (!date?.isValid) return 'Não entendi essa data. Escolha uma data válida.';
  if (date < DateTime.now().setZone(config.timezone).startOf('day')) return 'Essa data já passou. Escolha outra data.';
  if (BUSINESS.schedule.closedWeekdays.includes(date.weekday)) return 'Esse negócio não atende nesse dia. Escolha outro dia.';
  return null;
}

export async function getAvailableSlots({ serviceId, date }) {
  const service = findServiceById(serviceId);
  if (!service) throw new Error('Serviço não encontrado.');
  const dateError = validateBookingDate(date);
  if (dateError) throw new Error(dateError);
  const busyEvents = await listBusyEvents(date);
  return { service, date, slots: buildSlots(date, service.duration, busyEvents) };
}

export async function isSlotAvailable({ serviceId, start }) {
  const service = findServiceById(serviceId);
  if (!service || !start?.isValid) return false;
  const dateError = validateBookingDate(start.startOf('day'));
  if (dateError) return false;
  const busyEvents = await listBusyEvents(start.startOf('day'));
  return buildSlots(start.startOf('day'), service.duration, busyEvents)
    .some((slot) => slot.toISO() === start.toISO());
}

export async function confirmBooking({ serviceId, start, customerName, chatId }) {
  const service = findServiceById(serviceId);
  if (!service || !start?.isValid) throw new Error('Serviço ou horário inválido.');
  if (!(await isSlotAvailable({ serviceId, start }))) {
    throw new Error('Esse horário não está mais disponível. Consulte os horários novamente.');
  }
  const booking = await createBooking({ service, start, customerName, chatId });
  return { booking, service, start };
}
