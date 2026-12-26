const COST_FIELDS = ["costPrice", "weightedAverageCost", "averageCost", "unitCost", "costPerUnit"];

export function resolveInventoryUnitCost(item, fallback = null) {
  for (const field of COST_FIELDS) {
    const raw = item?.[field];
    if (raw === null || raw === undefined || raw === "") continue;
    const value = Number(raw);
    if (Number.isFinite(value) && value >= 0) return value;
  }
  if (fallback === null || fallback === undefined || fallback === "") return null;
  const value = Number(fallback);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

export function calculateInventoryValuation(items = []) {
  let totalValue = 0;
  let valuedItemCount = 0;
  let unvaluedItemCount = 0;
  let invalidBalanceCount = 0;
  for (const item of items) {
    const stock = Number(item?.stockOnHand);
    if (item?.stockOnHand === null || item?.stockOnHand === undefined || item?.stockOnHand === "" || !Number.isFinite(stock) || stock < 0) {
      invalidBalanceCount += 1;
      continue;
    }
    const unitCost = resolveInventoryUnitCost(item);
    if (unitCost === null) {
      unvaluedItemCount += 1;
      continue;
    }
    totalValue += stock * unitCost;
    valuedItemCount += 1;
  }
  return { totalValue: Number(totalValue.toFixed(4)), valuedItemCount, unvaluedItemCount, invalidBalanceCount };
}
