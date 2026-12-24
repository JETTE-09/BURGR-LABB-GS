
export function getInventoryAlerts(items = []) {
  return items.filter(item => {
    const stock = item.stockOnHand;
    if (typeof stock !== "number" || !Number.isFinite(stock)) return false;
    const raw = item.reorderLevel ?? item.minimumStock ?? item.lowStockAt;
    const threshold = raw == null || raw === "" ? null : Number(raw);
    return stock <= 0 ||
      (threshold !== null && Number.isFinite(threshold) && threshold >= 0 && stock <= threshold);
  }).map(item => {
    const raw = item.reorderLevel ?? item.minimumStock ?? item.lowStockAt;
    const threshold = raw == null || raw === "" ? null : Number(raw);
    return {
      ...item,
      alertStatus: item.stockOnHand <= 0 ? "out_of_stock" : "low_stock",
      reorderThreshold: Number.isFinite(threshold) ? threshold : null,
      suggestedQuantity: Number.isFinite(threshold)
        ? Math.max(0, threshold - item.stockOnHand)
        : null
    };
  });
}
