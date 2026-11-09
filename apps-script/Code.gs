/**
 * API mínima do Google Calendar para o bot da barbearia.
 *
 * Antes de publicar:
 * 1. Troque APP_SECRET por um segredo longo e aleatório.
 * 2. Se não usar o calendário principal, preencha CALENDAR_ID.
 * 3. Execute a função testarAutorizacao uma vez e aceite as permissões.
 */
const APP_SECRET = 'TROQUE-ESTE-SEGREDO-ANTES-DE-PUBLICAR';
const CALENDAR_ID = 'primary';

function doGet() {
  return resposta({ ok: true, service: 'barbearia-calendar-api' });
}

function doPost(e) {
  try {
    const body = JSON.parse((e.postData && e.postData.contents) || '{}');
    if (body.secret !== APP_SECRET) return resposta({ ok: false, error: 'unauthorized' });

    if (body.action === 'listBusyEvents') return listarEventos(body);
    if (body.action === 'createBooking') return criarAgendamento(body);
    if (body.action === 'listCustomerBookings') return listarAgendamentosDoCliente(body);
    if (body.action === 'cancelCustomerBooking') return cancelarAgendamentoDoCliente(body);
    return resposta({ ok: false, error: 'unknown_action' });
  } catch (error) {
    return resposta({ ok: false, error: String(error && error.message ? error.message : error) });
  }
}

function calendario() {
  return CALENDAR_ID === 'primary'
    ? CalendarApp.getDefaultCalendar()
    : CalendarApp.getCalendarById(CALENDAR_ID);
}

function listarEventos(body) {
  const calendar = calendario();
  if (!calendar) throw new Error('Calendário não encontrado');
  const start = new Date(body.timeMin);
  const end = new Date(body.timeMax);
  const events = calendar.getEvents(start, end).map(function (event) {
    return { start: event.getStartTime().toISOString(), end: event.getEndTime().toISOString() };
  });
  return resposta({ ok: true, events: events });
}

function criarAgendamento(body) {
  const calendar = calendario();
  if (!calendar) throw new Error('Calendário não encontrado');
  const start = new Date(body.start);
  const end = new Date(body.end);
  const event = calendar.createEvent(body.summary, start, end, {
    description: body.description || ''
  });
  // Tags ficam nas propriedades privadas do evento e não aparecem na agenda.
  // customerTag é um HMAC calculado pelo bot; o ID do cliente não é gravado.
  if (body.customerTag) event.setTag('customerTag', String(body.customerTag));
  if (body.serviceId) event.setTag('serviceId', String(body.serviceId));
  return resposta({ ok: true, id: event.getId(), title: event.getTitle() });
}

function listarAgendamentosDoCliente(body) {
  const calendar = calendario();
  if (!calendar) throw new Error('Calendário não encontrado');
  const tag = String(body.customerTag || '');
  if (!/^[0-9a-f]{64}$/.test(tag)) throw new Error('customerTag inválido');
  const start = new Date(body.timeMin);
  const end = new Date(body.timeMax);
  const events = calendar.getEvents(start, end)
    .filter(function (event) { return event.getTag('customerTag') === tag; })
    .map(function (event) {
      return {
        id: event.getId(),
        start: event.getStartTime().toISOString(),
        end: event.getEndTime().toISOString(),
        serviceId: event.getTag('serviceId') || null,
      };
    });
  return resposta({ ok: true, events: events });
}

// Só apaga o evento do próprio cliente e que ainda não começou.
// Evento inexistente e evento de outra pessoa dão a mesma resposta.
function cancelarAgendamentoDoCliente(body) {
  const calendar = calendario();
  if (!calendar) throw new Error('Calendário não encontrado');
  const tag = String(body.customerTag || '');
  if (!/^[0-9a-f]{64}$/.test(tag)) throw new Error('customerTag inválido');
  const eventId = String(body.eventId || '');
  if (!eventId) throw new Error('eventId inválido');
  const event = calendar.getEventById(eventId);
  if (!event || event.getTag('customerTag') !== tag) return resposta({ ok: false, error: 'not_found' });
  if (event.getStartTime().getTime() <= Date.now()) return resposta({ ok: false, error: 'already_started' });
  const cancelled = {
    id: event.getId(),
    start: event.getStartTime().toISOString(),
    end: event.getEndTime().toISOString(),
    serviceId: event.getTag('serviceId') || null,
  };
  event.deleteEvent();
  return resposta({ ok: true, event: cancelled });
}

function testarAutorizacao() {
  calendario().getName();
}

function resposta(data) {
  return ContentService
    .createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}
