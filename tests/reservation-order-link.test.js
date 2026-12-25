import { test } from "node:test";
import assert from "node:assert/strict";
import { buildReservationOrderLink } from "../src/services/reservationOrderLink.js";

const input = () => ({
  reservation: {
    status: "seated", guestId: "guest-1", guestName: "Existing Guest",
    tableId: "table-1", table: "T1"
  },
  tableRecord: { status: "occupied", currentGuestName: "Existing Guest" },
  reservationId: "reservation-1",
  tableId: "table-1",
  tableName: "T1",
  guestId: "guest-1",
  customerName: "Existing Guest",
  orderId: "sale-1",
  orderNumber: "BL-0000001",
  actorUid: "cashier",
  now: new Date("2026-12-26T00:00:00.000Z")
});

test("links a seated reservation to its matching occupied table and POS order", () => {
  const result = buildReservationOrderLink(input());
  assert.equal(result.salesOrderId, "sale-1");
  assert.equal(result.orderNumber, "BL-0000001");
  assert.equal(result.orderStatus, "new");
  assert.equal(result.updatedBy, "cashier");
});

test("supports an unlinked reservation when the POS customer name matches", () => {
  const data = input();
  data.reservation = { ...data.reservation, guestId: "" };
  const result = buildReservationOrderLink(data);
  assert.equal(result.guestId, "guest-1");
});

test("does not create a link when no reservation context is supplied", () => {
  assert.equal(buildReservationOrderLink({ ...input(), reservationId: "" }), null);
});

test("rejects unseated, mismatched, unavailable or already-linked reservations", () => {
  assert.throws(() => buildReservationOrderLink({
    ...input(), reservation: { ...input().reservation, status: "booked" }
  }), /Seat the reservation/);
  assert.throws(() => buildReservationOrderLink({ ...input(), guestId: "other-guest" }), /customer profiles do not match/);
  assert.throws(() => buildReservationOrderLink({
    ...input(), reservation: { ...input().reservation, guestId: "" }, customerName: "Different Guest"
  }), /customer profiles do not match/);
  assert.throws(() => buildReservationOrderLink({ ...input(), tableName: "T2" }), /assigned table/);
  assert.throws(() => buildReservationOrderLink({
    ...input(), tableRecord: { status: "available", currentGuestName: "Existing Guest" }
  }), /no longer occupied/);
  assert.throws(() => buildReservationOrderLink({
    ...input(), reservation: { ...input().reservation, salesOrderId: "existing-sale" }
  }), /already has a linked POS order/);
});
