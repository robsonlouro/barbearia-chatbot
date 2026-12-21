import test from 'node:test';
import assert from 'node:assert/strict';
import { DateTime } from 'luxon';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createBusinessRuntime } from '../src/business-runtime.js';
import { createAppointmentConfirmationService } from '../src/appointment-confirmation.js';
import { businessIdentity } from '../src/identity.js';

const configPath = fileURLToPath(new URL('../businesses/barbearia-classica.v1.json', import.meta.url));
const readConfig = async () => JSON.parse(await readFile(configPath, 'utf8'));

function start(runtime) {
  return DateTime.fromISO('2026-10-26T09:00:00', { zone: runtime.timezone });
}

test('confirms directly when staff approval is not required', async () => {
  const runtime = createBusinessRuntime(await readConfig());
  const calls = [];
  const service = createAppointmentConfirmationService({
    runtime,
    bookingService: { async confirmBooking(input) { calls.push(input); return { booking: { id: 'event-1' } }; } },
  });

  const result = await service.confirm({
    identity: businessIdentity(runtime.businessId, 'telegram', 'chat-1'),
    serviceId: 'corte',
    start: start(runtime),
    customerName: 'Carlos',
  });

  assert.equal(result.status, 'confirmed');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].chatId, 'chat-1');
});

test('requests staff approval and never books directly when policy requires it', async () => {
  const config = await readConfig();
  config.policies.staffApprovalCapabilities = ['appointment.confirm'];
  const runtime = createBusinessRuntime(config);
  const calls = [];
  const approvals = {
    async request(input) { calls.push(input); return { status: 'pending', approvalId: 'approval-1' }; },
  };
  let directCalls = 0;
  const service = createAppointmentConfirmationService({
    runtime,
    humanApprovalService: approvals,
    bookingService: { async confirmBooking() { directCalls += 1; return {}; } },
  });

  const result = await service.confirm({
    identity: businessIdentity(runtime.businessId, 'telegram', 'chat-1'),
    serviceId: 'corte',
    start: start(runtime),
    customerName: 'Carlos',
  });

  assert.deepEqual(result, { status: 'pending', approvalId: 'approval-1' });
  assert.equal(directCalls, 0);
  assert.equal(calls[0].capability, 'appointment.confirm');
  assert.equal(calls[0].payload.serviceId, 'corte');
  assert.equal(calls[0].payload.start, start(runtime).toISO());
  assert.match(calls[0].summary, /Carlos — Corte masculino/);
});

test('fails closed when approval is required but approval infrastructure is unavailable', async () => {
  const config = await readConfig();
  config.policies.staffApprovalCapabilities = ['appointment.confirm'];
  const runtime = createBusinessRuntime(config);
  let directCalls = 0;
  const service = createAppointmentConfirmationService({
    runtime,
    bookingService: { async confirmBooking() { directCalls += 1; return {}; } },
  });

  assert.deepEqual(await service.confirm({
    identity: businessIdentity(runtime.businessId, 'telegram', 'chat-1'),
    serviceId: 'corte',
    start: start(runtime),
    customerName: 'Carlos',
  }), { status: 'approval_unavailable' });
  assert.equal(directCalls, 0);
});

test('does not request approval through an uncertified calendar adapter', async () => {
  const config = await readConfig();
  config.policies.staffApprovalCapabilities = ['appointment.confirm'];
  const runtime = createBusinessRuntime(config);
  let requestCalls = 0;
  let directCalls = 0;
  const service = createAppointmentConfirmationService({
    runtime,
    approvalAvailable: false,
    humanApprovalService: { async request() { requestCalls += 1; return { status: 'pending' }; } },
    bookingService: { async confirmBooking() { directCalls += 1; return {}; } },
  });

  assert.deepEqual(await service.confirm({
    identity: businessIdentity(runtime.businessId, 'telegram', 'chat-1'),
    serviceId: 'corte',
    start: start(runtime),
    customerName: 'Carlos',
  }), { status: 'approval_unavailable' });
  assert.equal(requestCalls, 0);
  assert.equal(directCalls, 0);
});

test('rejects identities scoped to a different business', async () => {
  const runtime = createBusinessRuntime(await readConfig());
  const service = createAppointmentConfirmationService({
    runtime,
    bookingService: { async confirmBooking() { return {}; } },
  });

  await assert.rejects(() => service.confirm({
    identity: businessIdentity('pizzaria-centro', 'telegram', 'chat-1'),
    serviceId: 'corte',
    start: start(runtime),
  }), /outro negócio/);
});

test('passes the proposal key to direct bookings only when the calendar honors it', async () => {
  const runtime = createBusinessRuntime(await readConfig());
  const identity = businessIdentity(runtime.businessId, 'telegram', 'chat-1');
  const calls = [];
  const bookingService = { async confirmBooking(input) { calls.push(input); return { booking: { id: 'event-1' } }; } };

  const idempotent = createAppointmentConfirmationService({ runtime, bookingService, inFlight: new Set() });
  await idempotent.confirm({ identity, serviceId: 'corte', start: start(runtime), customerName: 'Carlos', idempotencyKey: 'proposal-1' });

  const legacyCalendar = createAppointmentConfirmationService({ runtime, bookingService, calendarSupportsIdempotency: false, inFlight: new Set() });
  await legacyCalendar.confirm({ identity, serviceId: 'corte', start: start(runtime), customerName: 'Carlos', idempotencyKey: 'proposal-1' });

  assert.equal(calls[0].idempotencyKey, 'proposal-1');
  assert.equal('idempotencyKey' in calls[1], false, 'um Apps Script sem idempotência rejeitaria a chave');
});

test('does not run two confirmations of the same conversation at the same time', async () => {
  const runtime = createBusinessRuntime(await readConfig());
  const identity = businessIdentity(runtime.businessId, 'telegram', 'chat-1');
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let bookings = 0;
  const service = createAppointmentConfirmationService({
    runtime,
    inFlight: new Set(),
    bookingService: { async confirmBooking() { bookings += 1; await gate; return { booking: { id: 'event-1' } }; } },
  });
  const request = { identity, serviceId: 'corte', start: start(runtime), customerName: 'Carlos' };

  const first = service.confirm(request);
  const second = await service.confirm(request);
  const otherCustomer = service.confirm({ ...request, identity: businessIdentity(runtime.businessId, 'telegram', 'chat-2') });
  release();

  assert.deepEqual(second, { status: 'in_progress' });
  assert.equal((await first).status, 'confirmed');
  assert.equal((await otherCustomer).status, 'confirmed', 'a trava é por conversa, não global');
  assert.equal(bookings, 2);

  const afterRelease = await service.confirm(request);
  assert.equal(afterRelease.status, 'confirmed', 'a trava é liberada ao terminar');
});

test('releases the in-flight lock when the booking fails', async () => {
  const runtime = createBusinessRuntime(await readConfig());
  const identity = businessIdentity(runtime.businessId, 'telegram', 'chat-1');
  let attempts = 0;
  const service = createAppointmentConfirmationService({
    runtime,
    inFlight: new Set(),
    bookingService: { async confirmBooking() { attempts += 1; if (attempts === 1) throw new Error('agenda indisponível'); return { booking: { id: 'event-1' } }; } },
  });
  const request = { identity, serviceId: 'corte', start: start(runtime), customerName: 'Carlos' };

  await assert.rejects(service.confirm(request), /agenda indisponível/);
  assert.equal((await service.confirm(request)).status, 'confirmed');
});
