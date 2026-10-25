function freezeDraft(draft) {
  const items = Object.freeze(draft.items.map((item) => Object.freeze(item)));
  return Object.freeze({ ...draft, items });
}

export function createOrderDraftService({ runtime }) {
  if (!runtime?.businessId || typeof runtime.findProductById !== 'function' || !Array.isArray(runtime.products)) {
    throw new Error('BusinessRuntime inválido para preparar pedidos.');
  }

  const fractionDigits = new Intl.NumberFormat(runtime.locale, {
    style: 'currency',
    currency: runtime.business.currency,
  }).resolvedOptions().maximumFractionDigits;
  const scale = 10 ** fractionDigits;

  function toMinorUnits(amount, label) {
    if (!Number.isFinite(amount) || amount < 0) {
      throw new Error(`${label} deve ser um valor monetário não negativo.`);
    }
    const minorUnits = Math.round(amount * scale);
    if (!Number.isSafeInteger(minorUnits) || Math.abs(minorUnits / scale - amount) > 1e-8) {
      throw new Error(`${label} excede a precisão da moeda ${runtime.business.currency}.`);
    }
    return minorUnits;
  }

  function prepareOrder({ items }) {
    if (!Array.isArray(items) || items.length === 0) {
      throw new Error('O pedido precisa ter ao menos um produto.');
    }

    const lines = items.map((input, index) => {
      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new Error(`items[${index}] deve ser um objeto.`);
      }
      const extraKeys = Object.keys(input).filter((key) => !['productId', 'quantity'].includes(key));
      if (extraKeys.length) {
        throw new Error(`items[${index}] contém campos não permitidos: ${extraKeys.join(', ')}.`);
      }
      if (typeof input.productId !== 'string' || input.productId.trim() === '') {
        throw new Error(`items[${index}].productId deve ser um texto não vazio.`);
      }
      if (!Number.isInteger(input.quantity) || input.quantity < 1 || input.quantity > 99) {
        throw new Error(`items[${index}].quantity deve ser um inteiro entre 1 e 99.`);
      }

      const product = runtime.findProductById(input.productId.trim());
      if (!product) throw new Error(`Produto não encontrado: ${input.productId}.`);
      const unitPriceMinor = toMinorUnits(product.price, `Preço de ${product.name}`);
      const lineTotalMinor = unitPriceMinor * input.quantity;
      if (!Number.isSafeInteger(lineTotalMinor)) throw new Error('O valor da linha excede o limite seguro.');

      return {
        productId: product.id,
        name: product.name,
        quantity: input.quantity,
        unitPrice: unitPriceMinor / scale,
        lineTotal: lineTotalMinor / scale,
      };
    });

    const totalMinorUnits = lines.reduce((sum, line) => {
      const lineMinorUnits = Math.round(line.lineTotal * scale);
      const total = sum + lineMinorUnits;
      if (!Number.isSafeInteger(total)) throw new Error('O total do pedido excede o limite seguro.');
      return total;
    }, 0);

    return freezeDraft({
      businessId: runtime.businessId,
      configVersion: runtime.configVersion,
      currency: runtime.business.currency,
      items: lines,
      total: totalMinorUnits / scale,
    });
  }

  return Object.freeze({ prepareOrder });
}
