import { doc } from "firebase/firestore";
import { calculateLoyaltyPoints, DEFAULT_LOYALTY_CONFIG, pointsExpiryDate } from "./loyaltyRewards.js";

export async function prepareLoyaltyReward(transaction, {
  db, store, orderId, guestId, total, config = DEFAULT_LOYALTY_CONFIG, context = {}
}) {
  if (!guestId) return null;
  const guestRef = doc(db, "stores", store, "guests", guestId);
  const ledgerRef = doc(db, "stores", store, "guests", "loyalty", "records", `sale_${orderId}`);
  const lotRef = doc(db, "stores", store, "guests", guestId, "pointLots", `sale_${orderId}`);
  const [guestSnap, ledgerSnap, lotSnap] = await Promise.all([
    transaction.get(guestRef), transaction.get(ledgerRef), transaction.get(lotRef)
  ]);
  if (!guestSnap.exists() || ledgerSnap.exists() || lotSnap.exists()) return null;
  const points = calculateLoyaltyPoints(total, config, context);
  if (points <= 0) return null;
  const before = Math.max(0, Math.floor(Number(guestSnap.data().loyaltyPoints) || 0));
  const after = before + points;
  const earnedAt = new Date();
  const expiresAt = pointsExpiryDate(earnedAt, config.pointsExpiryMonths || 12);
  return { guestRef, ledgerRef, lotRef, guestId, orderId, points, before, after,
    guestName: guestSnap.data().name || "", expiresAt };
}
export function applyLoyaltyReward(transaction, reward, { orderNumber, actorUid, now }) {
  if (!reward) return;
  transaction.update(reward.guestRef, { loyaltyPoints: reward.after, updatedAt: now });
  transaction.set(reward.ledgerRef, {
    guestId: reward.guestId, guestName: reward.guestName, change: reward.points,
    before: reward.before, after: reward.after, type: "purchase_reward",
    reason: "Automatic loyalty points for eligible net merchandise spend",
    salesOrderId: reward.orderId, orderNumber: orderNumber || reward.orderId,
    createdAt: now, createdBy: actorUid || "", expiresAt: reward.expiresAt
  });
  transaction.set(reward.lotRef, {
    guestId: reward.guestId, points: reward.points, remaining: reward.points,
    earnedAt: now, expiresAt: reward.expiresAt, sourceOrderId: reward.orderId,
    createdAt: now
  });
}
