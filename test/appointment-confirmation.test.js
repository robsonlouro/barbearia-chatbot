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
    customerName: 'Robson',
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
    customerName: 'Robson',
  });

  assert.deepEqual(result, { status: 'pending', approvalId: 'approval-1' });
  assert.equal(directCalls, 0);
  assert.equal(calls[0].capability, 'appointment.confirm');
  assert.equal(calls[0].payload.serviceId, 'corte');
  assert.equal(calls[0].payload.start, start(runtime).toISO());
  assert.match(calls[0].summary, /Robson — Corte masculino/);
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
    customerName: 'Robson',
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
    customerName: 'Robson',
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
