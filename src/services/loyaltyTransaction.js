import { doc } from "firebase/firestore";
import { calculateLoyaltyPoints } from "./loyaltyRewards.js";

export async function prepareLoyaltyReward(transaction, {
  db, store, orderId, guestId, total
}) {
  if (!guestId) return null;

  const guestRef = doc(db, "stores", store, "guests", guestId);
  const ledgerRef = doc(
    db, "stores", store, "guests", "loyalty", "records", `sale_${orderId}`
  );
  const [guestSnap, ledgerSnap] = await Promise.all([
    transaction.get(guestRef),
    transaction.get(ledgerRef)
  ]);

  if (!guestSnap.exists() || ledgerSnap.exists()) return null;

  const points = calculateLoyaltyPoints(total);
  if (points <= 0) return null;

  const rawBalance = Number(guestSnap.data().loyaltyPoints || 0);
  const before = Number.isFinite(rawBalance) && rawBalance >= 0
    ? Math.floor(rawBalance) : 0;

  return {
    guestRef, ledgerRef, guestId, orderId, points,
    before, after: before + points,
    guestName: guestSnap.data().name || ""
  };
}

export function applyLoyaltyReward(transaction, reward, {
  orderNumber, actorUid, now
}) {
  if (!reward) return;

  transaction.update(reward.guestRef, {
    loyaltyPoints: reward.after,
    updatedAt: now
  });
  transaction.set(reward.ledgerRef, {
    guestId: reward.guestId,
    guestName: reward.guestName,
    change: reward.points,
    before: reward.before,
    after: reward.after,
    type: "purchase_reward",
    reason: "Automatic reward: 1 point per ₱100 spent",
    salesOrderId: reward.orderId,
    orderNumber: orderNumber || reward.orderId,
    createdAt: now,
    createdBy: actorUid || ""
  });
}
