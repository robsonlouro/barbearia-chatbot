import { DateTime } from 'luxon';
import { BookingCancellationError } from './calendar.js';
import { isExplicitCancellation, isExplicitKeep } from './confirmation.js';
import { appendTurn, sanitizeHistory } from './conversation-history.js';
import { cancellationErrorMessage } from './cancel-buttons.js';
import { formatDate, formatTime } from './date.js';

// Um pedido de cancelamento vale por 30 minutos; depois disso, prepara de novo.
const CANCELLATION_TTL_MINUTES = 30;

export function activeCancellation(session, now = DateTime.now()) {
  const pending = session?.pendingCancellation;
  if (!pending?.eventId || !pending.preparedAt) return null;
  const age = now.diff(DateTime.fromISO(pending.preparedAt), 'minutes').minutes;
  return age >= 0 && age <= CANCELLATION_TTL_MINUTES ? pending : null;
}

// Um toque duplo, ou toque e texto ao mesmo tempo, não chamam a agenda duas vezes.
const sharedInFlight = new Set();

// Caminho único de cancelamento, usado pelos botões, pela resposta digitada e pela IA.
// O cancelamento é sempre uma ação do sistema sobre um pedido explícito do cliente.
export function createCancellationService({ runtime, bookingService, sessionStore, customerTagFor, inFlight = sharedInFlight }) {
  const { getSession, saveSession } = sessionStore;
  const lockKey = (eventId) => `${runtime.businessId}:${eventId}`;

  async function remember(identity, eventId) {
    await saveSession(identity, { ...(await getSession(identity)), pendingCancellation: { eventId, preparedAt: DateTime.now().toISO() } });
  }

  async function forget(identity) {
    const session = await getSession(identity);
    if (session.pendingCancellation) await saveSession(identity, { ...session, pendingCancellation: null });
  }

  async function cancel(identity, eventId) {
    const key = lockKey(eventId);
    if (inFlight.has(key)) return { ok: false, reason: 'busy' };
    const customerTag = customerTagFor(identity);
    if (!customerTag) return { ok: false, reason: 'unavailable' };
    inFlight.add(key);
    try {
      const cancelled = await bookingService.cancelBooking({ customerTag, eventId });
      await forget(identity);
      return { ok: true, cancelled };
    } catch (error) {
      if (!(error instanceof BookingCancellationError)) throw error;
      await forget(identity);
      return { ok: false, reason: error.code };
    } finally {
      inFlight.delete(key);
    }
  }

  const bookingLine = (booking) => `${booking.serviceName} — ${formatDate(booking.start, runtime)} às ${formatTime(booking.start)}`;
  const cancelledText = (booking) => `Agendamento cancelado:\n\n${bookingLine(booking)}\n\nQuando quiser marcar de novo, digite /start.`;

  function failureText(reason) {
    if (reason === 'busy') return 'Já estou cancelando este agendamento.';
    if (reason === 'unavailable') return 'O cancelamento ainda não está disponível.';
    return cancellationErrorMessage(reason);
  }

  // Resposta digitada a "Confirma o cancelamento?": decidida pelo sistema, não pela IA.
  // Devolve null quando não há pedido pendente ou o texto não é sim/não claro;
  // nesse caso a mensagem segue para a IA normalmente.
  async function answerPending({ identity, text, session }) {
    const pending = activeCancellation(session);
    if (!pending) return null;
    let reply;
    if (isExplicitCancellation(text)) {
      const result = await cancel(identity, pending.eventId);
      reply = result.ok ? cancelledText(result.cancelled) : failureText(result.reason);
    } else if (isExplicitKeep(text)) {
      await forget(identity);
      reply = 'Combinado, seu agendamento continua marcado.';
    } else {
      return null;
    }
    // Registra o turno no histórico para a IA saber o que aconteceu.
    const current = await getSession(identity);
    await saveSession(identity, { ...current, history: appendTurn(sanitizeHistory(current.history), { user: text, assistant: reply }) });
    return reply;
  }

  return Object.freeze({ remember, forget, cancel, answerPending, bookingLine, cancelledText, failureText });
}
