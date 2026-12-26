const asArray = value => Array.isArray(value) ? value : value == null ? [] : [value];
const optionLabel = option => String(option?.name || option?.label || "").trim();
const money = value => Number(Number(value).toFixed(2));


/**
 * Calculate the number of sellable menu units from the current inventory snapshot.
 * Recipe components may be raw materials or prepared sub-recipes; both are consumed
 * from their own on-hand balance by POS completion. Repeated recipe lines are combined
 * before calculating availability so stock is never overstated.
 */
export function calculatePosProductAvailability(product, inventoryItems = []) {
  if (product?.outOfStock === true) {
    return { available: 0, reason: "This menu item has been manually marked 86." };
  }

  if (product?.stockMode === "stocked") {
    const stock = product.stockOnHand;
    if (typeof stock !== "number" || !Number.isFinite(stock) || stock < 0) {
      return { available: 0, reason: "Finished-product stock has not been counted." };
    }
    const available = Math.floor(stock);
    return {
      available,
      reason: available === 0 ? "No finished-product stock is currently on hand." : ""
    };
  }

  const recipe = Array.isArray(product?.recipe) ? product.recipe : [];
  if (!recipe.length) {
    return { available: 0, reason: "A valid recipe is required before this item can be ordered." };
  }

  const inventoryById = new Map(inventoryItems.map(item => [String(item.id), item]));
  const requirements = new Map();
  for (const line of recipe) {
    const ingredientId = String(line?.ingredientId || "").trim();
    const quantity = Number(line?.quantity);
    if (!ingredientId || !Number.isFinite(quantity) || quantity <= 0) {
      return { available: 0, reason: "The recipe contains a missing ingredient or invalid quantity." };
    }
    const existing = requirements.get(ingredientId);
    requirements.set(ingredientId, {
      quantity: (existing?.quantity || 0) + quantity,
      name: line.ingredientName || existing?.name || ingredientId
    });
  }

  let available = Infinity;
  let limiting = null;
  for (const [ingredientId, requirement] of requirements) {
    const material = inventoryById.get(ingredientId);
    if (!material || !["raw_material", "sub_recipe"].includes(material.recordType)) {
      return {
        available: 0,
        reason: `Recipe component ${requirement.name} is missing or is not a raw material / prepared sub-recipe.`
      };
    }
    const stock = material.stockOnHand;
    if (typeof stock !== "number" || !Number.isFinite(stock) || stock < 0) {
      return {
        available: 0,
        reason: `Stock has not been counted for ${material.name || requirement.name}.`
      };
    }
    const componentLimit = Math.floor(stock / requirement.quantity);
    if (componentLimit < available) {
      available = componentLimit;
      limiting = {
        name: material.name || requirement.name,
        stock,
        required: requirement.quantity,
        unit: material.unit || ""
      };
    }
  }

  const count = Number.isFinite(available) ? available : 0;
  return {
    available: count,
    reason: count === 0 && limiting
      ? `Insufficient ${limiting.name}: ${limiting.stock} ${limiting.unit} on hand; ${limiting.required} ${limiting.unit} required per menu item.`
      : ""
  };
}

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

// Deterministic quantity allocation for split-check workflows.
// Every original order-line unit must be assigned once, and all identifiers are canonicalized.
function normalizePosCheckAllocations(orderLines, allocations) {
  if (!Array.isArray(orderLines) || !Array.isArray(allocations) || allocations.length === 0) {
    throw new Error("Split checks require order lines and at least one allocation.");
  }

  const expected = new Map();
  for (const line of orderLines) {
    const lineId = String(line?.lineId || line?.id || line?.productId || "").trim();
    const quantity = Number(line?.quantity);
    if (!lineId || !Number.isInteger(quantity) || quantity <= 0) {
      throw new Error("The original order contains an invalid line for split checks.");
    }
    if (expected.has(lineId)) {
      throw new Error("The original order contains duplicate line identifiers; split checks cannot safely distinguish them.");
    }
    expected.set(lineId, quantity);
  }

  const assigned = new Map();
  const checkIds = new Set();
  const allocationPairs = new Set();
  const normalized = [];

  for (const allocation of allocations) {
    const lineId = String(allocation?.lineId || "").trim();
    const checkId = String(allocation?.checkId || "").trim();
    const quantity = Number(allocation?.quantity);
    if (!expected.has(lineId)) throw new Error("A split allocation references an unknown order line.");
    if (!checkId || !Number.isInteger(quantity) || quantity <= 0) {
      throw new Error("Each split allocation needs a check and a positive whole-number quantity.");
    }
    const pair = JSON.stringify([lineId, checkId]);
    if (allocationPairs.has(pair)) {
      throw new Error("A split allocation repeats the same order line and check; combine its quantity into one allocation.");
    }
    allocationPairs.add(pair);
    checkIds.add(checkId);
    assigned.set(lineId, (assigned.get(lineId) || 0) + quantity);
    if (assigned.get(lineId) > expected.get(lineId)) {
      throw new Error("Split allocations exceed the original order quantity.");
    }
    normalized.push({ lineId, checkId, quantity });
  }

  for (const [lineId, quantity] of expected) {
    if ((assigned.get(lineId) || 0) !== quantity) {
      throw new Error("Every original order quantity must be assigned exactly once across split checks.");
    }
  }
  return { checkIds: [...checkIds].sort(), allocations: normalized };
}

export function validatePosCheckAllocations(orderLines, allocations) {
  return normalizePosCheckAllocations(orderLines, allocations).checkIds;
}

// Build a deterministic split-check pricing plan from immutable order-line snapshots.
// Discounts are allocated proportionally by check subtotal; the final check absorbs
// the rounding remainder so split totals always reconcile to the original order total.
export function buildPosSplitCheckPlan(orderLines, allocations, discountAmount = 0) {
  const normalized = normalizePosCheckAllocations(orderLines, allocations);
  const linesById = new Map(orderLines.map(line => [
    String(line.lineId || line.id || line.productId || "").trim(), line
  ]));
  const checkSubtotals = new Map(normalized.checkIds.map(id => [id, 0]));

  for (const allocation of normalized.allocations) {
    const line = linesById.get(allocation.lineId);
    const unitPrice = Number(line.price);
    if (!Number.isFinite(unitPrice) || unitPrice < 0) {
      throw new Error("An original order line has an invalid snapshotted unit price.");
    }
    const amount = money(unitPrice * allocation.quantity);
    checkSubtotals.set(allocation.checkId, money(checkSubtotals.get(allocation.checkId) + amount));
  }

  const subtotal = money([...checkSubtotals.values()].reduce((sum, value) => sum + value, 0));
  const discount = Number(discountAmount);
  if (!Number.isFinite(discount) || discount < 0 || discount > subtotal) {
    throw new Error("The order discount is invalid for split-check allocation.");
  }

  let remainingDiscount = money(discount);
  let remainingSubtotal = subtotal;
  const checks = normalized.checkIds.map((checkId, index) => {
    const checkSubtotal = checkSubtotals.get(checkId);
    const checkDiscount = index === normalized.checkIds.length - 1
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
      allocations: normalized.allocations
        .filter(row => row.checkId === checkId)
        .map(row => ({ lineId: row.lineId, quantity: row.quantity }))
    };
  });

  const total = money(checks.reduce((sum, check) => sum + check.total, 0));
  if (total !== money(subtotal - discount)) {
    throw new Error("Split-check totals do not reconcile to the original order total.");
  }
  return { subtotal, discountAmount: money(discount), total, checks };
}


// Calculate partial-payment allocation across split checks without mutating source records.
// A payment may be divided across checks, but each check cannot be over-settled.
export function buildPosCheckPaymentPlan(checks, paymentAllocations = []) {
  if (!Array.isArray(checks) || checks.length === 0 || !Array.isArray(paymentAllocations)) {
    throw new Error("Payment allocation requires at least one split check.");
  }

  const checkBalances = new Map();
  for (const check of checks) {
    const checkId = String(check?.checkId || "").trim();
    const total = Number(check?.total);
    if (!checkId || !Number.isFinite(total) || total < 0 || checkBalances.has(checkId)) {
      throw new Error("The split-check plan contains an invalid or duplicate check.");
    }
    const alreadyPaid = Number(check?.paidAmount || 0);
    if (!Number.isFinite(alreadyPaid) || alreadyPaid < 0 || alreadyPaid > total) {
      throw new Error("A split check has an invalid existing paid amount.");
    }
    checkBalances.set(checkId, { total: money(total), paidAmount: money(alreadyPaid) });
  }

  const seenAllocations = new Set();
  const normalizedAllocations = [];
  for (const allocation of paymentAllocations) {
    const checkId = String(allocation?.checkId || "").trim();
    const paymentId = String(allocation?.paymentId || "").trim();
    const amountApplied = Number(allocation?.amountApplied);
    if (!checkBalances.has(checkId)) {
      throw new Error("A payment allocation references an unknown split check.");
    }
    if (!paymentId || !Number.isFinite(amountApplied) || amountApplied <= 0) {
      throw new Error("Each payment allocation needs a payment ID and a positive applied amount.");
    }
    const pair = JSON.stringify([paymentId, checkId]);
    if (seenAllocations.has(pair)) {
      throw new Error("A payment is allocated more than once to the same split check.");
    }
    seenAllocations.add(pair);
    const balance = checkBalances.get(checkId);
    balance.paidAmount = money(balance.paidAmount + amountApplied);
    if (balance.paidAmount > balance.total) {
      throw new Error("Payment allocations exceed the amount due on a split check.");
    }
    normalizedAllocations.push({ paymentId, checkId, amountApplied: money(amountApplied) });
  }

  const plannedChecks = [...checkBalances.entries()].map(([checkId, balance]) => {
    const balanceDue = money(balance.total - balance.paidAmount);
    return {
      checkId,
      total: balance.total,
      paidAmount: balance.paidAmount,
      balanceDue,
      paymentStatus: balanceDue === 0 ? "paid" : balance.paidAmount > 0 ? "partially_paid" : "unpaid"
    };
  });
  const total = money(plannedChecks.reduce((sum, check) => sum + check.total, 0));
  const totalPaid = money(plannedChecks.reduce((sum, check) => sum + check.paidAmount, 0));
  return {
    total,
    totalPaid,
    balanceDue: money(total - totalPaid),
    checks: plannedChecks,
    allocations: normalizedAllocations
  };
}
