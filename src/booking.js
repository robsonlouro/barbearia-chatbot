import { defaultBusinessRuntime } from './business.js';
import { createBookingService } from './booking-service.js';
import { listBusyEvents, buildSlots, createBooking } from './calendar.js';

export { createBookingService } from './booking-service.js';

const calendarAdapter = {
  listBusyEvents: (day, runtime) => listBusyEvents(day, runtime),
  buildSlots: (day, duration, busyEvents, runtime) => buildSlots(day, duration, busyEvents, runtime),
  createBooking: (booking, runtime) => createBooking(booking, runtime),
};

const defaultBookingService = createBookingService({ runtime: defaultBusinessRuntime, calendar: calendarAdapter });

// Compatibilidade temporária com os handlers antigos, que usam o runtime padrão.
export const findServiceById = (serviceId) => defaultBookingService.findServiceById(serviceId);
export const validateBookingDate = (date) => defaultBookingService.validateBookingDate(date);
export const getAvailableSlots = (args) => defaultBookingService.getAvailableSlots(args);
export const isSlotAvailable = (args) => defaultBookingService.isSlotAvailable(args);
export const confirmBooking = (args) => defaultBookingService.confirmBooking(args);
