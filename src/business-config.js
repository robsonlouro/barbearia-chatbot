import fs from 'node:fs';

const supportedCapabilities = new Set([
  'availability.check',
  'appointment.prepare',
  'appointment.confirm',
  'appointment.list',
  'appointment.cancel',
  'human_handoff.request',
]);

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isNonEmptyString = (value) => typeof value === 'string' && value.trim().length > 0;

function addStringIssue(issues, object, key, path) {
  if (!isRecord(object) || !isNonEmptyString(object[key])) {
    issues.push(`${path} deve ser um texto não vazio.`);
  }
}

function validateItems(items, path, issues, kind) {
  if (!Array.isArray(items)) {
    issues.push(`${path} deve ser uma lista.`);
    return;
  }
  const ids = new Set();
  for (const [index, item] of items.entries()) {
    const itemPath = `${path}[${index}]`;
    if (!isRecord(item)) {
      issues.push(`${itemPath} deve ser um objeto.`);
      continue;
    }
    addStringIssue(issues, item, 'id', `${itemPath}.id`);
    addStringIssue(issues, item, 'name', `${itemPath}.name`);
    if (isNonEmptyString(item.id)) {
      if (ids.has(item.id)) issues.push(`${itemPath}.id está duplicado em ${path}.`);
      ids.add(item.id);
    }
    if (typeof item.price !== 'number' || !Number.isFinite(item.price) || item.price < 0) {
      issues.push(`${itemPath}.price deve ser um número maior ou igual a zero.`);
    }
    if (kind === 'service' && (!Number.isInteger(item.durationMinutes) || item.durationMinutes <= 0)) {
      issues.push(`${itemPath}.durationMinutes deve ser um inteiro maior que zero.`);
    }
    if (item.aliases !== undefined && (!Array.isArray(item.aliases) || item.aliases.some((alias) => !isNonEmptyString(alias)))) {
      issues.push(`${itemPath}.aliases deve conter apenas textos não vazios.`);
    }
  }
}

export function validateBusinessConfig(value) {
  const issues = [];
  if (!isRecord(value)) return ['A configuração do negócio deve ser um objeto.'];

  addStringIssue(issues, value, 'id', 'id');
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value.id || '')) {
    issues.push('id deve usar letras minúsculas, números e hífens.');
  }
  if (!Number.isInteger(value.version) || value.version < 1) {
    issues.push('version deve ser um inteiro maior que zero.');
  }
  addStringIssue(issues, value, 'displayName', 'displayName');
  addStringIssue(issues, value, 'locale', 'locale');
  addStringIssue(issues, value, 'currency', 'currency');
  if (!/^[A-Z]{3}$/.test(value.currency || '')) issues.push('currency deve ser um código de três letras maiúsculas.');
  addStringIssue(issues, value, 'timezone', 'timezone');
  if (isNonEmptyString(value.timezone)) {
    try { new Intl.DateTimeFormat('en', { timeZone: value.timezone }); }
    catch { issues.push('timezone não é um fuso horário reconhecido.'); }
  }
  if (!isRecord(value.schedule)) {
    issues.push('schedule deve ser um objeto.');
  } else {
    const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
    if (!timePattern.test(value.schedule.openingTime || '')) issues.push('schedule.openingTime deve usar HH:mm.');
    if (!timePattern.test(value.schedule.closingTime || '')) issues.push('schedule.closingTime deve usar HH:mm.');
    if (timePattern.test(value.schedule.openingTime || '') &&
        timePattern.test(value.schedule.closingTime || '') &&
        value.schedule.openingTime >= value.schedule.closingTime) {
      issues.push('schedule.closingTime deve ser posterior a schedule.openingTime.');
    }
    if (!Number.isInteger(value.schedule.slotIntervalMinutes) || value.schedule.slotIntervalMinutes <= 0) {
      issues.push('schedule.slotIntervalMinutes deve ser um inteiro maior que zero.');
    }
    if (!Array.isArray(value.schedule.closedWeekdays) ||
        value.schedule.closedWeekdays.some((day) => !Number.isInteger(day) || day < 1 || day > 7) ||
        new Set(value.schedule.closedWeekdays).size !== value.schedule.closedWeekdays.length) {
      issues.push('schedule.closedWeekdays deve conter dias da semana únicos entre 1 e 7.');
    }
  }

  if (!isRecord(value.messages) || !isNonEmptyString(value.messages.closedDay)) {
    issues.push('messages.closedDay deve ser um texto não vazio.');
  }

  if (!isRecord(value.assistant)) {
    issues.push('assistant deve ser um objeto.');
  } else {
    addStringIssue(issues, value.assistant, 'persona', 'assistant.persona');
    if (!Array.isArray(value.assistant.instructions) ||
        value.assistant.instructions.length === 0 ||
        value.assistant.instructions.some((instruction) => !isNonEmptyString(instruction))) {
      issues.push('assistant.instructions deve conter pelo menos uma instrução não vazia.');
    }
  }

  if (!isRecord(value.catalog)) {
    issues.push('catalog deve ser um objeto.');
  } else {
    validateItems(value.catalog.services, 'catalog.services', issues, 'service');
    validateItems(value.catalog.products, 'catalog.products', issues, 'product');
  }

  if (!isRecord(value.policies)) {
    issues.push('policies deve ser um objeto.');
  } else {
    if (typeof value.policies.requireCustomerConfirmation !== 'boolean') {
      issues.push('policies.requireCustomerConfirmation deve ser booleano.');
    }
    const approvals = value.policies.staffApprovalCapabilities;
    if (!Array.isArray(approvals) || approvals.some((name) => !supportedCapabilities.has(name))) {
      issues.push('policies.staffApprovalCapabilities contém uma capacidade inválida.');
    }
  }

  if (!isRecord(value.workflow)) {
    issues.push('workflow deve ser um objeto.');
  } else {
    if (!['appointment', 'general'].includes(value.workflow.goal)) {
      if (value.workflow.goal === 'order') {
        issues.push('workflow.goal=order ainda não está habilitado; confirmação e execução de pedidos não estão implementadas.');
      } else {
        issues.push('workflow.goal deve ser appointment ou general.');
      }
    }
    if (!Array.isArray(value.workflow.collect) ||
        value.workflow.collect.some((field) => !isNonEmptyString(field))) {
      issues.push('workflow.collect deve ser uma lista de textos não vazios.');
    }
  }

  if (!Array.isArray(value.capabilities) ||
      value.capabilities.some((name) => !supportedCapabilities.has(name))) {
    issues.push('capabilities contém uma capacidade não suportada.');
  } else if (new Set(value.capabilities).size !== value.capabilities.length) {
    issues.push('capabilities não pode conter itens duplicados.');
  }
  if (value.workflow?.goal === 'appointment' &&
      isRecord(value.policies) &&
      value.policies.requireCustomerConfirmation === false) {
    issues.push('policies.requireCustomerConfirmation deve ser true para agendamentos.');
  }

  if (Array.isArray(value.policies?.staffApprovalCapabilities) &&
      Array.isArray(value.capabilities) &&
      value.policies.staffApprovalCapabilities.some((name) => !value.capabilities.includes(name))) {
    issues.push('policies.staffApprovalCapabilities deve conter apenas capacidades habilitadas pelo negócio.');
  }

  const requirements = {
    appointment: { capabilities: ['availability.check', 'appointment.prepare', 'appointment.confirm'], catalog: 'services' },
  };
  const requirement = requirements[value.workflow?.goal];
  if (requirement) {
    for (const name of requirement.capabilities) {
      if (Array.isArray(value.capabilities) && !value.capabilities.includes(name)) {
        issues.push(`workflow.goal=${value.workflow.goal} requer a capacidade ${name}.`);
      }
    }
    const items = value.catalog?.[requirement.catalog];
    if (Array.isArray(items) && items.length === 0) {
      issues.push(`workflow.goal=${value.workflow.goal} requer ao menos um item em catalog.${requirement.catalog}.`);
    }
  }

  return issues;
}

export function loadBusinessConfig(filePath) {
  let value;
  try {
    value = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    throw new Error(`Não foi possível ler a configuração do negócio: ${error.message}`, { cause: error });
  }

  const issues = validateBusinessConfig(value);
  if (issues.length) {
    throw new Error(`Configuração do negócio inválida:\n- ${issues.join('\n- ')}`);
  }
  return value;
}
