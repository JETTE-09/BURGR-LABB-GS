export function calculateLoyaltyPoints(total) {
  const amount = Number(total);
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  return Math.floor(amount / 100);
}
