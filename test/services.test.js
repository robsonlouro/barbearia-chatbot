import test from 'node:test';
import assert from 'node:assert/strict';
import { BUSINESS } from '../src/business.js';
import { findService, formatCurrency, SERVICES } from '../src/services.js';

test('loads the service catalog from the active business definition', () => {
  assert.equal(SERVICES.length, BUSINESS.catalog.services.length);
  assert.equal(SERVICES.find((service) => service.id === 'corte').duration, 45);
  assert.equal(SERVICES.find((service) => service.id === 'corte').durationMinutes, 45);
});

test('finds configured services using normalized aliases', () => {
  assert.equal(findService('quero cortar o cabelo').id, 'corte');
  assert.equal(findService('aparar a barba').id, 'barba');
  assert.equal(findService('sobrancelhás').id, 'sobrancelha');
});

test('formats prices using the configured locale and currency', () => {
  const formatted = formatCurrency(40);
  assert.ok(formatted.startsWith('R$'));
  assert.ok(formatted.includes('40,00'));
});
