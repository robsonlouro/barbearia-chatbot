import { DateTime } from 'luxon';
import { pendingProposal } from './confirmation-buttons.js';
import { isExplicitConfirmation } from './confirmation.js';
import { appendTurn, sanitizeHistory } from './conversation-history.js';
import { formatDate, formatTime } from './date.js';

// Caminho único para confirmar a proposta guardada na sessão: usado pelo botão
// "Confirmar agendamento" e pelo "sim" digitado. Em 10/11/2026 o modelo respondeu
// "foi confirmado" a um "sim, confirmo" sem gravar nada (livro, seção 11.47).
// Devolve o texto para o cliente e, para o botão, o aviso curto do Telegram.
export function createProposalConfirmation({
  runtime,
  appointmentConfirmation,
  sessionStore,
  customerTagFor,
  isApprovalStillPending = async () => true,
}) {
  const { getSession, saveSession, clearSession } = sessionStore;

  async function confirm({ identity, session, customerName }) {
    const proposal = pendingProposal(session);
    if (!proposal) {
      return { status: 'stale', callbackText: 'Este resumo não vale mais.', reply: 'Esse resumo não vale mais. Escolha o horário de novo ou continue pela conversa.' };
    }
    const outcome = await appointmentConfirmation.confirm({
      identity,
      serviceId: proposal.serviceId,
      start: DateTime.fromISO(proposal.start, { zone: runtime.timezone }),
      customerName: session.customerName || customerName,
      idempotencyKey: session.confirmationKey,
      customerTag: customerTagFor(identity),
      onPending: ({ approvalId }) => saveSession(identity, { ...session, step: 'awaiting_staff', pendingApprovalId: approvalId }),
    });
    if (outcome.status === 'in_progress') {
      return { status: 'in_progress', callbackText: 'Já estou confirmando este agendamento.', reply: null };
    }
    if (outcome.status === 'approval_unavailable') {
      return { status: 'approval_unavailable', callbackText: 'Aprovação não disponível.', reply: 'Este negócio exige aprovação da equipe, mas o recurso não está configurado. O agendamento não foi criado.' };
    }
    if (outcome.status === 'notification_failed') {
      await saveSession(identity, { ...session, step: 'confirm', pendingApprovalId: null });
      return { status: 'notification_failed', callbackText: 'Não consegui avisar a equipe.', reply: 'Não consegui avisar a equipe. O agendamento não foi criado; tente novamente mais tarde.' };
    }
    if (outcome.status === 'pending') {
      if (!(await isApprovalStillPending(outcome.approvalId))) {
        await clearSession(identity);
        return { status: 'processed', reply: 'A equipe já processou sua solicitação. Confira as mensagens do bot para ver o resultado.' };
      }
      return { status: 'pending', reply: 'Solicitei a aprovação da equipe para este horário. Avisarei você quando houver uma decisão. Para cancelar enquanto ainda aguarda, use /cancelar.' };
    }
    if (outcome.status !== 'confirmed') {
      return { status: 'invalid', callbackText: 'Não consegui validar o agendamento.', reply: 'Não consegui validar esse agendamento. Inicie novamente com /start.' };
    }
    const { service, start } = outcome.booking;
    await clearSession(identity);
    return { status: 'confirmed', reply: `Agendamento confirmado!\n\n${service.name}\n${formatDate(start, runtime)} às ${formatTime(start)}\n\nAté lá!` };
  }

  // "Sim, confirmo" digitado com uma proposta pendente: decidido pelo sistema, como o botão.
  // Devolve null quando não há proposta ou o texto não é uma confirmação clara;
  // nesse caso a mensagem segue para a IA normalmente.
  async function answerTyped({ identity, text, session, customerName }) {
    if (session.pendingApprovalId || !pendingProposal(session) || !isExplicitConfirmation(text)) return null;
    const result = await confirm({ identity, session, customerName });
    const reply = result.reply || result.callbackText;
    // Com a sessão encerrada não há histórico a manter; nos demais casos, registra o turno.
    if (!['confirmed', 'processed', 'in_progress'].includes(result.status)) {
      const current = await getSession(identity);
      await saveSession(identity, { ...current, history: appendTurn(sanitizeHistory(current.history), { user: text, assistant: reply }) });
    }
    return reply;
  }

  return Object.freeze({ confirm, answerTyped });
}
