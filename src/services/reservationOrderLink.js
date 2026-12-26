export function buildReservationOrderLink({
  reservation, tableRecord, reservationId, tableId, tableName,
  guestId, customerName, orderId, orderNumber, actorUid, now
}) {
  if (!reservationId) return null;
  if (!reservation) throw new Error("The linked reservation no longer exists.");
  if (reservation.status !== "seated") throw new Error("Seat the reservation before starting its POS order.");
  const linkedGuestId = reservation.guestId || "";
  const suppliedGuestId = guestId || "";
  const suppliedName = String(customerName || "").trim().toLowerCase();
  const reservedName = String(reservation.guestName || "").trim().toLowerCase();
  if (linkedGuestId ? linkedGuestId !== suppliedGuestId : !suppliedName || suppliedName !== reservedName) {
    throw new Error("The reservation and POS customer profiles do not match.");
  }
  if (!tableId || reservation.tableId !== tableId || !tableName ||
      reservation.table !== tableName) {
    throw new Error("The POS table does not match the reservation's assigned table.");
  }
  if (!tableRecord || tableRecord.status !== "occupied") {
    throw new Error("The reservation table is no longer occupied by this seating.");
  }
  if (tableRecord.currentGuestName && tableRecord.currentGuestName !== reservation.guestName) {
    throw new Error("The occupied table is assigned to a different guest.");
  }
  if (reservation.salesOrderId) throw new Error("This reservation already has a linked POS order.");
  if (!orderId || !orderNumber || !actorUid || !now) {
    throw new Error("The POS order identity and actor are required to link this reservation.");
  }
  return {
    salesOrderId: orderId,
    ...(suppliedGuestId && !linkedGuestId ? { guestId: suppliedGuestId } : {}),
    orderNumber,
    orderStatus: "new",
    orderLinkedAt: now,
    updatedAt: now,
    updatedBy: actorUid
  };
}
