import { timingSafeEqual } from 'node:crypto';
import { businessIdentity } from './identity.js';
import { isHandoffActive } from './handoff-service.js';
import { isCurrentProposal, pendingProposal } from './confirmation-buttons.js';
import { cancellationErrorMessage } from './cancel-buttons.js';
import { safeError } from './log-safety.js';

// Porta interna para a vitrine do Instagram (repositório vitrine-instagram).
// POST /channels/instagram/messages com o cabeçalho x-vitrine-secret (VITRINE_AGENT_SECRET).
// Entrada: { userId, name, text, payload, messageId }. Saída: { replies: [{ text, buttons: [{ title, payload }] }] }.
// Usa os mesmos serviços do Telegram (IA, confirmação pelo código, cancelamento em dois passos);
// só muda o desenho: botões viram respostas rápidas do Instagram (título até 20 caracteres).

export const INSTAGRAM_PATH = '/channels/instagram/messages';
const MAX_BODY_BYTES = 64 * 1024;
const SEEN_LIMIT = 2000;
const CONFIRM_PREFIX = 'confirm:yes:';
const CONFIRM_NO = 'confirm:no';
const CANCEL_ASK = 'cancel:ask:';
const CANCEL_YES = 'cancel:yes:';
const CANCEL_KEEP = 'cancel:keep';
const HUMAN_HINT = 'Para falar com uma pessoa da equipe, toque em "Trocar agente" e escolha "Falar conosco".';
const COMMANDS_HINT = 'Você pode escrever "meus agendamentos" para ver ou desmarcar seus horários.';

const say = (text, buttons = []) => ({ text, buttons });
const normalize = (text) => String(text ?? '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ');

const TEXT_COMMANDS = new Map([
  ['meusagendamentos', 'bookings'], ['meus agendamentos', 'bookings'], ['agendamentos', 'bookings'], ['meus horarios', 'bookings'],
  ['humano', 'human'], ['atendente', 'human'],
  ['start', 'start'], ['comecar', 'start'], ['recomecar', 'start'],
]);

export function parseTextCommand(text) {
  return TEXT_COMMANDS.get(normalize(text).replace(/^\//, '')) || null;
}

export function sameSecret(received, expected) {
  if (!expected || typeof received !== 'string') return false;
  const a = Buffer.from(received);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export const proposalButtons = (confirmationKey) => [
  { title: 'Confirmar', payload: `${CONFIRM_PREFIX}${confirmationKey}` },
  { title: 'Escolher outro', payload: CONFIRM_NO },
];
export const cancelButtons = (eventId) => [
  { title: 'Sim, cancelar', payload: `${CANCEL_YES}${eventId}` },
  { title: 'Manter', payload: CANCEL_KEEP },
];

export function createInstagramResponder({
  runtime, sessions, bookingService, cancellation, proposalConfirmation, customerTagFor, answer, aiEnabled, log = console,
}) {
  const { getSession, saveSession, clearSession } = sessions;
  const seen = new Set();

  async function welcome(identity) {
    await clearSession(identity);
    const services = runtime.services.map((service) => `• ${service.name} (${service.duration} min): ${runtime.formatCurrency(service.price)}`).join('\n');
    return say(`Olá! Eu sou o assistente da ${runtime.business.displayName}. ✂️\n\n${services}\n\nMe diga o serviço e o dia que você prefere, por exemplo "corte amanhã à tarde".\n\n${COMMANDS_HINT}`);
  }

  async function myBookings(identity) {
    const tag = customerTagFor(identity);
    if (!tag) return say('A consulta de agendamentos ainda não está disponível.');
    try {
      const bookings = await bookingService.listUpcomingBookings({ customerTag: tag });
      if (!bookings.length) return say('Você não tem agendamentos futuros. É só me dizer o serviço e o dia para marcar.');
      const lines = bookings.map((booking) => `• ${cancellation.bookingLine(booking)}`);
      const canCancel = runtime.capabilities.includes('appointment.cancel');
      // O Instagram aceita até 13 respostas rápidas; "Trocar agente" ocupa uma.
      const buttons = canCancel
        ? bookings.filter((booking) => booking.id).slice(0, 10).map((booking) => ({ title: `Cancelar ${booking.start.toFormat('dd/LL HH:mm')}`, payload: `${CANCEL_ASK}${booking.id}` }))
        : [];
      const footer = buttons.length ? ['', 'Para desmarcar, toque no horário abaixo.'] : [];
      return say(['Seus próximos agendamentos:', '', ...lines, ...footer].join('\n'), buttons);
    } catch (error) {
      log.error('Falha ao listar agendamentos do cliente:', safeError(error));
      return say('Não consegui consultar seus agendamentos agora. Tente novamente em instantes.');
    }
  }

  async function onPayload(identity, session, payload, customerName) {
    if (payload.startsWith(CONFIRM_PREFIX)) {
      if (session.pendingApprovalId) return say('Seu agendamento já foi encaminhado para a equipe.');
      if (!isCurrentProposal(session, payload.slice(CONFIRM_PREFIX.length))) {
        return say('Esse resumo não vale mais. Me diga de novo o dia e o horário que você quer.');
      }
      try {
        const result = await proposalConfirmation.confirm({ identity, session, customerName });
        return say(result.reply || result.callbackText || 'Pronto.');
      } catch (error) {
        log.error('Falha ao confirmar agendamento:', safeError(error));
        return say('Tive um problema ao gravar o agendamento. Ele não deve ser considerado confirmado; confira em "meus agendamentos" em instantes.');
      }
    }
    if (payload === CONFIRM_NO) {
      await saveSession(identity, { ...session, confirmationKey: null });
      return say('Sem problema! Me diga outro dia ou horário.');
    }
    if (payload.startsWith(CANCEL_ASK)) {
      const tag = customerTagFor(identity);
      try {
        const booking = tag && (await bookingService.listUpcomingBookings({ customerTag: tag })).find((item) => item.id === payload.slice(CANCEL_ASK.length));
        if (!booking) return say(cancellationErrorMessage('not_found'));
        await cancellation.remember(identity, booking.id);
        return say(`Cancelar este agendamento?\n\n${cancellation.bookingLine(booking)}`, cancelButtons(booking.id));
      } catch (error) {
        log.error('Falha ao preparar cancelamento:', safeError(error));
        return say('Não consegui consultar seus agendamentos agora. Tente novamente em instantes.');
      }
    }
    if (payload.startsWith(CANCEL_YES)) {
      try {
        const result = await cancellation.cancel(identity, payload.slice(CANCEL_YES.length));
        return say(result.ok ? cancellation.cancelledText(result.cancelled).replace('digite /start', 'é só me chamar') : cancellation.failureText(result.reason));
      } catch (error) {
        log.error('Falha ao cancelar agendamento:', safeError(error));
        return say('Não consegui cancelar agora. Tente novamente em instantes.');
      }
    }
    if (payload === CANCEL_KEEP) {
      await cancellation.forget(identity);
      return say('Combinado, seu agendamento continua marcado.');
    }
    return null;
  }

  return async function respond({ userId, name, text, payload, messageId }) {
    // A vitrine já barra reenvios do Meta; aqui é a segunda trava, pelo mesmo ID.
    if (messageId) {
      if (seen.has(messageId)) return { replies: [] };
      seen.add(messageId);
      if (seen.size > SEEN_LIMIT) seen.delete(seen.values().next().value);
    }
    const identity = businessIdentity(runtime.businessId, 'instagram', userId);
    const customerName = typeof name === 'string' && name.trim() ? name.trim().slice(0, 80) : 'Cliente Instagram';
    const session = await getSession(identity);
    if (isHandoffActive(session)) return { replies: [say(HUMAN_HINT)] };

    if (typeof payload === 'string' && payload) {
      const reply = await onPayload(identity, session, payload, customerName);
      if (reply) return { replies: [reply] };
    }

    const command = parseTextCommand(text);
    if (command === 'start') return { replies: [await welcome(identity)] };
    if (command === 'bookings') return { replies: [await myBookings(identity)] };
    if (command === 'human') return { replies: [say(HUMAN_HINT)] };

    const message = typeof text === 'string' ? text.trim().slice(0, 1000) : '';
    if (!message) return { replies: [say('Pode escrever o serviço e o dia que você quer?')] };
    if (session.pendingApprovalId) return { replies: [say('Seu agendamento está aguardando a equipe.')] };

    // "Sim"/"não" a um cancelamento e "sim" a uma proposta são decididos aqui, como os botões.
    try {
      const cancelled = await cancellation.answerPending({ identity, text: message, session });
      if (cancelled) return { replies: [say(cancelled.replace('digite /start', 'é só me chamar'))] };
      const confirmed = await proposalConfirmation.answerTyped({ identity, text: message, session, customerName });
      if (confirmed) return { replies: [say(confirmed)] };
    } catch (error) {
      log.error('Falha ao confirmar ou cancelar pelo Instagram:', safeError(error));
      return { replies: [say('Tive um problema ao gravar. Nada deve ser considerado confirmado; confira em "meus agendamentos" em instantes.')] };
    }

    if (!aiEnabled) return { replies: [say('O assistente está indisponível agora. Tente de novo em alguns minutos.')] };
    try {
      const effects = {};
      const reply = await answer({ identity, text: message, customerName, session, effects });
      const proposal = pendingProposal(await getSession(identity));
      const buttons = effects.cancelPrompt ? cancelButtons(effects.cancelPrompt.eventId) : proposal ? proposalButtons(proposal.confirmationKey) : [];
      const replies = [say(reply, buttons)];
      if (effects.showCancelOptions) replies.push(await myBookings(identity));
      return { replies };
    } catch (error) {
      log.error('OpenAI error:', { status: error?.status, code: error?.code, type: error?.type });
      return { replies: [say('Tive uma instabilidade agora. Tente de novo em alguns minutos.')] };
    }
  };
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) { reject(Object.assign(new Error('Corpo grande demais.'), { status: 413 })); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(Object.assign(new Error('JSON inválido.'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

export function createInstagramChannelHandler({ respond, secret, limit = null, log = console }) {
  return async function handle(req, res) {
    // Qualquer erro inesperado vira 500: a vitrine nunca fica esperando sem resposta.
    try {
      if (!sameSecret(req.headers['x-vitrine-secret'], secret)) return send(res, 401, { error: 'não autorizado' });
      let body;
      try { body = await readJson(req); } catch (error) { return send(res, error.status || 400, { error: error.message }); }
      if (typeof body?.userId !== 'string' || !body.userId.trim()) return send(res, 400, { error: 'userId é obrigatório' });
      // Demonstração: texto livre conta no limite diário; botões não (demo-limit.js).
      if (limit && typeof body.text === 'string' && body.text.trim() && !limit.allow(`instagram:${body.userId}`)) {
        return send(res, 200, { replies: [{ text: limit.message, buttons: [] }] });
      }
      return send(res, 200, await respond(body));
    } catch (error) {
      log.error('Falha ao atender mensagem do Instagram:', safeError(error));
      if (!res.headersSent) return send(res, 500, { error: 'falha interna' });
      return res.end();
    }
  };
}
