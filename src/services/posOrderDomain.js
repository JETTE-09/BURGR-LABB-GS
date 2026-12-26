const asArray = value => Array.isArray(value) ? value : value == null ? [] : [value];
const optionLabel = option => String(option?.name || option?.label || "").trim();
const money = value => Number(Number(value).toFixed(2));

export function normalizePosLineSelections(product, line = {}) {
  const modifierGroups = Array.isArray(product.modifierGroups) ? product.modifierGroups
    : Array.isArray(product.modifiers) ? product.modifiers : [];
  const addOnGroups = Array.isArray(product.addOnGroups) ? product.addOnGroups
    : Array.isArray(product.addOns) ? product.addOns : [];
  const choices = line.choices && typeof line.choices === "object" ? line.choices : {};
  const extras = line.extras && typeof line.extras === "object" ? line.extras : {};
  const modifierRows = [];
  const addOnRows = [];
  let modifierDelta = 0;
  let addOnTotal = 0;

  for (const group of modifierGroups) {
    const key = String(group.id || group.name || "");
    const selectedRows = asArray(choices[key]);
    const min = Number(group.minSelections ?? (group.required ? 1 : 0));
    const max = Number(group.maxSelections ?? 1);
    if (!Number.isInteger(min) || !Number.isInteger(max) || min < 0 || max < min) {
      throw new Error(`Modifier group ${group.name || key} has invalid selection limits.`);
    }
    if (selectedRows.length < min || selectedRows.length > max) {
      throw new Error(`Choose between ${min} and ${max} options for ${group.name || "this item"}.`);
    }
    const seen = new Set();
    for (const selected of selectedRows) {
      const selectedName = optionLabel(selected);
      const match = (Array.isArray(group.options) ? group.options : Array.isArray(group.choices) ? group.choices : [])
        .find(option => optionLabel(option) === selectedName);
      if (!selectedName || !match || seen.has(selectedName)) {
        throw new Error(`An unrecognized or duplicate modifier was selected for ${product.name || product.id}.`);
      }
      seen.add(selectedName);
      const priceDelta = Number(match.priceDelta ?? match.price ?? 0);
      if (!Number.isFinite(priceDelta)) throw new Error("A configured modifier has an invalid price.");
      modifierDelta += priceDelta;
      modifierRows.push({ group: group.name || key, name: optionLabel(match), priceDelta: money(priceDelta) });
    }
  }
  for (const key of Object.keys(choices)) {
    if (!modifierGroups.some(group => String(group.id || group.name || "") === key)) {
      throw new Error("The order contains an unknown modifier group.");
    }
  }

  const configuredAddOns = addOnGroups.flatMap(group =>
    (Array.isArray(group.options) ? group.options : Array.isArray(group.choices) ? group.choices : [])
      .map(option => ({ group, option }))
  );
  for (const [name, selection] of Object.entries(extras)) {
    const quantity = Number(selection?.quantity || 0);
    if (!Number.isInteger(quantity) || quantity < 0) throw new Error(`Invalid add-on quantity for ${name}.`);
    if (quantity === 0) continue;
    const match = configuredAddOns.find(({ option }) => optionLabel(option) === name);
    if (!match) throw new Error(`The add-on ${name} is no longer configured for ${product.name || product.id}.`);
    const maxQuantity = Number(match.option.maxQuantity ?? 99);
    if (!Number.isInteger(maxQuantity) || maxQuantity < 0 || quantity > maxQuantity) {
      throw new Error(`The add-on quantity for ${name} exceeds its configured limit.`);
    }
    const price = Number(match.option.price ?? match.option.priceDelta ?? 0);
    if (!Number.isFinite(price) || price < 0) throw new Error(`The configured price for ${name} is invalid.`);
    addOnTotal += price * quantity;
    addOnRows.push({ name, quantity, price: money(price) });
  }

  return {
    modifierRows, addOnRows, modifierDelta: money(modifierDelta), addOnTotal: money(addOnTotal),
    removals: Array.isArray(line.removals) ? line.removals.filter(value => typeof value === "string").map(value => value.trim()).filter(Boolean) : [],
    notes: typeof line.kitchenNote === "string" ? line.kitchenNote.trim() : "",
    allergy: line.allergy === true
  };
}

// Deterministic quantity allocation for future split-check/payment workflows.
// Each allocation assigns a whole-number quantity of an original order line to one check.
export function validatePosCheckAllocations(orderLines, allocations) {
  if (!Array.isArray(orderLines) || !Array.isArray(allocations) || allocations.length === 0) {
    throw new Error("Split checks require order lines and at least one allocation.");
  }
  const expected = new Map(orderLines.map(line => [String(line.id || line.productId || ""), Number(line.quantity)]));
  if ([...expected].some(([id, qty]) => !id || !Number.isInteger(qty) || qty <= 0)) {
    throw new Error("The original order contains an invalid line for split checks.");
  }
  const assigned = new Map();
  const checkIds = new Set();
  for (const allocation of allocations) {
    const lineId = String(allocation.lineId || "");
    const checkId = String(allocation.checkId || "").trim();
    const quantity = Number(allocation.quantity);
    if (!expected.has(lineId)) throw new Error("A split allocation references an unknown order line.");
    if (!checkId || !Number.isInteger(quantity) || quantity <= 0) {
      throw new Error("Each split allocation needs a check and a positive whole-number quantity.");
    }
    checkIds.add(checkId);
    assigned.set(lineId, (assigned.get(lineId) || 0) + quantity);
    if (assigned.get(lineId) > expected.get(lineId)) {
      throw new Error("Split allocations exceed the original order quantity.");
    }
  }
  for (const [lineId, quantity] of expected) {
    if ((assigned.get(lineId) || 0) !== quantity) {
      throw new Error("Every original order quantity must be assigned exactly once across split checks.");
    }
  }
  return [...checkIds].sort();
}


// Build a deterministic split-check pricing plan from immutable order-line snapshots.
// Discounts are allocated proportionally by check subtotal; the final check absorbs
// the rounding remainder so split totals always reconcile to the original order total.
export function buildPosSplitCheckPlan(orderLines, allocations, discountAmount = 0) {
  const checkIds = validatePosCheckAllocations(orderLines, allocations);
  const linesById = new Map(orderLines.map(line => [String(line.id || line.productId || ""), line]));
  const checkSubtotals = new Map(checkIds.map(id => [id, 0]));
  for (const allocation of allocations) {
    const line = linesById.get(String(allocation.lineId));
    const unitPrice = Number(line.price);
    if (!Number.isFinite(unitPrice) || unitPrice < 0) {
      throw new Error("An original order line has an invalid snapshotted unit price.");
    }
    const amount = money(unitPrice * Number(allocation.quantity));
    checkSubtotals.set(allocation.checkId, money(checkSubtotals.get(allocation.checkId) + amount));
  }
  const subtotal = money([...checkSubtotals.values()].reduce((sum, value) => sum + value, 0));
  const discount = Number(discountAmount);
  if (!Number.isFinite(discount) || discount < 0 || discount > subtotal) {
    throw new Error("The order discount is invalid for split-check allocation.");
  }
  let remainingDiscount = money(discount);
  let remainingSubtotal = subtotal;
  const checks = checkIds.map((checkId, index) => {
    const checkSubtotal = checkSubtotals.get(checkId);
    const checkDiscount = index === checkIds.length - 1
      ? remainingDiscount
      : remainingSubtotal > 0
        ? money(discount * (checkSubtotal / subtotal))
        : 0;
    remainingDiscount = money(remainingDiscount - checkDiscount);
    remainingSubtotal = money(remainingSubtotal - checkSubtotal);
    return {
      checkId,
      subtotal: checkSubtotal,
      discountAmount: checkDiscount,
      total: money(checkSubtotal - checkDiscount),
      allocations: allocations.filter(row => row.checkId === checkId).map(row => ({
        lineId: String(row.lineId), quantity: Number(row.quantity)
      }))
    };
  });
  const total = money(checks.reduce((sum, check) => sum + check.total, 0));
  if (total !== money(subtotal - discount)) {
    throw new Error("Split-check totals do not reconcile to the original order total.");
  }
  return { subtotal, discountAmount: money(discount), total, checks };
}
