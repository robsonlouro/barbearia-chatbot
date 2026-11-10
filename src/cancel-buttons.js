import { InlineKeyboard } from 'grammy';

// Cancelar exige dois toques: "Cancelar …" na lista e "Sim, cancelar" na pergunta.
// O botão leva o ID do evento; quem decide se o cliente pode cancelá-lo é a agenda,
// que confere a etiqueta do cliente. Um botão forjado não cancela evento alheio.
const ASK_PREFIX = 'cancel:ask:';
const YES_PREFIX = 'cancel:yes:';
export const CANCEL_KEEP = 'cancel:keep';
export const CANCEL_ASK_PATTERN = /^cancel:ask:(.+)$/;
export const CANCEL_YES_PATTERN = /^cancel:yes:(.+)$/;

// O Telegram limita callback_data a 64 bytes.
const fits = (data) => Buffer.byteLength(data, 'utf8') <= 64;

export function shortBookingLabel(booking) {
  return `${booking.serviceName} · ${booking.start.toFormat('dd/LL HH:mm')}`;
}

// Um botão por agendamento. IDs que não cabem no limite ficam sem botão.
export function cancelListKeyboard(bookings) {
  const rows = bookings
    .filter((booking) => booking.id && fits(`${ASK_PREFIX}${booking.id}`))
    .map((booking) => [InlineKeyboard.text(`Cancelar ${shortBookingLabel(booking)}`, `${ASK_PREFIX}${booking.id}`)]);
  return rows.length ? InlineKeyboard.from(rows) : null;
}

export function cancelConfirmKeyboard(eventId) {
  const data = `${YES_PREFIX}${eventId}`;
  if (!eventId || !fits(data)) throw new Error('eventId inválido para o botão de cancelamento.');
  return new InlineKeyboard().text('Sim, cancelar', data).text('Manter', CANCEL_KEEP);
}

export function cancellationErrorMessage(code) {
  if (code === 'already_started') return 'Esse horário já começou ou já passou, então não dá para cancelar por aqui. Fale com a barbearia.';
  return 'Não encontrei esse agendamento na agenda. Ele pode já ter sido cancelado. Confira com /meusagendamentos.';
}
