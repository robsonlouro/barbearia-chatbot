import { DateTime } from 'luxon';
import { config } from './config.js';
import { SERVICES } from './services.js';
import { getSession, saveSession, clearSession } from './store.js';
import { listBusyEvents, buildSlots, createBooking } from './calendar.js';
import { telegramCustomerTag } from './telegram-customer-tag.js';
import { isExplicitConfirmation } from './confirmation.js';
import { pendingProposal } from './confirmation-buttons.js';
import { appendTurn, sanitizeHistory } from './conversation-history.js';
import { formatDate, formatTime } from './date.js';

// Um segundo toque em "Confirmar", ou toque e texto ao mesmo tempo, não cria outro evento.
const confirmingChats = new Set();

export const bookingConfirmedText = (service, start) => `Agendamento confirmado!\n\n${service.name}\n${formatDate(start)} às ${formatTime(start)}\n\nAté lá!`;

// Caminho único de confirmação, usado pelo botão e pelo "sim" digitado.
// Grava na agenda somente a proposta guardada na sessão, depois de revalidar o horário.
export async function confirmPendingBooking({ chatId, session, customerName }) {
  const proposal = pendingProposal(session);
  if (!proposal) return { ok: false, reason: 'none' };
  if (confirmingChats.has(String(chatId))) return { ok: false, reason: 'busy' };
  const service = SERVICES.find((item) => item.id === proposal.serviceId);
  const start = DateTime.fromISO(proposal.start, { zone: config.timezone });
  if (!service || !start.isValid) return { ok: false, reason: 'invalid' };
  confirmingChats.add(String(chatId));
  try {
    const day = start.startOf('day');
    const stillAvailable = buildSlots(day, service.duration, await listBusyEvents(day)).some((slot) => slot.toISO() === start.toISO());
    if (!stillAvailable) return { ok: false, reason: 'taken', service, start };
    await createBooking({ service, start, customerName: session.customerName || customerName || 'Cliente do Telegram', chatId, customerTag: telegramCustomerTag(chatId) });
    await clearSession(chatId);
    return { ok: true, service, start };
  } finally {
    confirmingChats.delete(String(chatId));
  }
}

// "Sim, confirmo" digitado com uma proposta pendente: decidido pelo sistema, como o botão.
// Antes, só o modelo decidia; em 10/11 ele respondeu "foi confirmado" sem gravar nada.
// Devolve null quando não há proposta ou o texto não é uma confirmação clara;
// nesse caso a mensagem segue para a IA normalmente.
export async function answerPendingBooking({ chatId, text, session, customerName }) {
  if (!pendingProposal(session) || !isExplicitConfirmation(text)) return null;
  const result = await confirmPendingBooking({ chatId, session, customerName });
  if (result.ok) return bookingConfirmedText(result.service, result.start);
  let reply;
  if (result.reason === 'busy') {
    return 'Já estou confirmando este agendamento.';
  } else if (result.reason === 'taken') {
    reply = `O horário das ${formatTime(result.start)} acabou de ser ocupado. Me diga outro horário para ${formatDate(result.start)} ou digite /start.`;
    // A proposta antiga não vale mais: um novo "sim" não pode reaproveitá-la.
    await saveSession(chatId, { ...(await getSession(chatId)), step: 'slot', pendingStart: null, start: null, confirmationKey: null });
  } else {
    reply = 'Não consegui validar esse agendamento. Inicie novamente com /start.';
    await clearSession(chatId);
  }
  const current = await getSession(chatId);
  await saveSession(chatId, { ...current, history: appendTurn(sanitizeHistory(current.history), { user: text, assistant: reply }) });
  return reply;
}
