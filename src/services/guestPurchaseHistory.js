function timestamp(value) {
  if (value?.toMillis) return value.toMillis();
  if (value?.toDate) return value.toDate().getTime();
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  const parsed = Date.parse(value || "");
  return Number.isFinite(parsed) ? parsed : 0;
}

export function buildGuestPurchaseHistory(sales = []) {
  const result = {};

  for (const sale of sales) {
    if (sale.status !== "completed" || !sale.guestId) continue;

    const guestId = sale.guestId;
    const total = Number(sale.total);
    if (!Number.isFinite(total)) continue;

    if (!result[guestId]) {
      result[guestId] = { orderCount: 0, totalSpend: 0, latestOrders: [] };
    }

    const history = result[guestId];
    history.orderCount += 1;
    history.totalSpend += total;
    history.latestOrders.push(sale);
  }

  for (const history of Object.values(result)) {
    history.latestOrders.sort((a, b) =>
      timestamp(b.completedAt || b.createdAt) -
      timestamp(a.completedAt || a.createdAt)
    );
    history.latestOrders = history.latestOrders.slice(0, 3);
    history.totalSpend = Math.round(history.totalSpend * 100) / 100;
  }

  return result;
}
