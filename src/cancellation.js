import { DateTime } from 'luxon';
import { cancelCustomerBooking, BookingCancellationError } from './calendar.js';
import { telegramCustomerTag } from './telegram-customer-tag.js';
import { getSession, saveSession } from './store.js';
import { isExplicitCancellation, isExplicitKeep } from './confirmation.js';
import { appendTurn, sanitizeHistory } from './conversation-history.js';
import { cancellationErrorMessage } from './cancel-buttons.js';
import { formatDate, formatTime } from './date.js';

// Um pedido de cancelamento vale por 30 minutos; depois disso, prepara de novo.
const CANCELLATION_TTL_MINUTES = 30;

export function activeCancellation(session) {
  const pending = session?.pendingCancellation;
  if (!pending?.eventId || !pending.preparedAt) return null;
  const age = DateTime.now().diff(DateTime.fromISO(pending.preparedAt), 'minutes').minutes;
  return age >= 0 && age <= CANCELLATION_TTL_MINUTES ? pending : null;
}

export async function rememberPendingCancellation(chatId, eventId) {
  await saveSession(chatId, { ...(await getSession(chatId)), pendingCancellation: { eventId, preparedAt: DateTime.now().toISO() } });
}

export async function forgetPendingCancellation(chatId) {
  const session = await getSession(chatId);
  if (session.pendingCancellation) await saveSession(chatId, { ...session, pendingCancellation: null });
}

const bookingLine = (booking) => `${booking.serviceName} — ${formatDate(booking.start)} às ${formatTime(booking.start)}`;
export const cancelledText = (booking) => `Agendamento cancelado:\n\n${bookingLine(booking)}\n\nQuando quiser marcar de novo, digite /start.`;

// Um toque duplo, ou toque e texto ao mesmo tempo, não chama a agenda duas vezes.
const inFlight = new Set();

// Caminho único de cancelamento, usado pelo botão e pela resposta digitada.
export async function cancelBookingFor(chatId, eventId) {
  if (inFlight.has(eventId)) return { ok: false, reason: 'busy' };
  const tag = telegramCustomerTag(chatId);
  if (!tag) return { ok: false, reason: 'unavailable' };
  inFlight.add(eventId);
  try {
    const cancelled = await cancelCustomerBooking(tag, eventId);
    await forgetPendingCancellation(chatId);
    return { ok: true, cancelled };
  } catch (error) {
    if (!(error instanceof BookingCancellationError)) throw error;
    await forgetPendingCancellation(chatId);
    return { ok: false, reason: error.code };
  } finally {
    inFlight.delete(eventId);
  }
}

export function cancellationFailureText(reason) {
  if (reason === 'busy') return 'Já estou cancelando este agendamento.';
  if (reason === 'unavailable') return 'O cancelamento ainda não está disponível.';
  return cancellationErrorMessage(reason);
}

// Resposta digitada a "Confirma o cancelamento?": decidida pelo sistema, não pela IA.
// Devolve null quando não há pedido pendente ou o texto não é sim/não claro;
// nesse caso a mensagem segue para a IA normalmente.
export async function answerPendingCancellation({ chatId, text, session }) {
  const pending = activeCancellation(session);
  if (!pending) return null;
  let reply;
  if (isExplicitCancellation(text)) {
    const result = await cancelBookingFor(chatId, pending.eventId);
    reply = result.ok ? cancelledText(result.cancelled) : cancellationFailureText(result.reason);
  } else if (isExplicitKeep(text)) {
    await forgetPendingCancellation(chatId);
    reply = 'Combinado, seu agendamento continua marcado.';
  } else {
    return null;
  }
  // Registra o turno no histórico para a IA saber o que aconteceu.
  const current = await getSession(chatId);
  await saveSession(chatId, { ...current, history: appendTurn(sanitizeHistory(current.history), { user: text, assistant: reply }) });
  return reply;
}
