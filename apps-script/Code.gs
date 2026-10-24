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
  return resposta({ ok: true, id: event.getId(), title: event.getTitle() });
}

function testarAutorizacao() {
  calendario().getName();
}

function resposta(data) {
  return ContentService
    .createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}
