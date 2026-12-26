// Domain-specific lifecycle contracts. Do not collapse distinct business
// workflows into one universal status enum.
export const ORDER_STATUSES = Object.freeze(["new", "preparing", "ready", "completed", "cancelled", "rejected"]);
export const ORDER_TRANSITIONS = Object.freeze({
  new: Object.freeze(["preparing", "cancelled", "rejected"]),
  preparing: Object.freeze(["ready", "cancelled"]),
  ready: Object.freeze(["completed", "cancelled", "preparing"]),
  completed: Object.freeze([]),
  cancelled: Object.freeze([]),
  rejected: Object.freeze([])
});
export const ATTENDANCE_STATUS_BY_EVENT = Object.freeze({
  clock_in: "working", break_start: "break", break_end: "working", clock_out: "out"
});
export const ATTENDANCE_TRANSITIONS = Object.freeze({
  out: Object.freeze(["clock_in"]),
  working: Object.freeze(["break_start", "clock_out"]),
  break: Object.freeze(["break_end"])
});
export const PAYROLL_TRANSITIONS = Object.freeze({
  Draft: Object.freeze(["Review Exceptions", "Approved"]),
  "Review Exceptions": Object.freeze(["Draft", "Approved"]),
  Approved: Object.freeze(["Review Exceptions", "Paid"]),
  Paid: Object.freeze([])
});
export const RECEIVABLE_PURCHASE_ORDER_STATUSES = Object.freeze(["sent", "ordered", "partially_received"]);
export const BLOCKED_SUPPLIER_BILL_PAYMENT_STATUSES = Object.freeze(["disputed", "pending_approval", "draft"]);
export const CASH_SHIFT_TRANSITIONS = Object.freeze({
  open: Object.freeze(["closed"]),
  closed: Object.freeze([])
});

export const RESERVATION_STATUSES = Object.freeze([
  "pending", "booked", "arrived", "seated", "completed", "cancelled", "no_show"
]);
export const RESERVATION_ACTIVE_STATUSES = Object.freeze([
  "pending", "booked", "arrived", "seated"
]);
export const RESERVATION_TRANSITIONS = Object.freeze({
  pending: Object.freeze(["booked", "cancelled", "no_show"]),
  booked: Object.freeze(["arrived", "seated", "cancelled", "no_show"]),
  arrived: Object.freeze(["seated", "cancelled", "no_show"]),
  seated: Object.freeze(["completed"]),
  completed: Object.freeze([]),
  cancelled: Object.freeze([]),
  no_show: Object.freeze([])
});
export const SUPPLIER_BILL_STATUSES = Object.freeze([
  "draft", "pending_approval", "unpaid", "partially_paid", "scheduled", "paid", "disputed"
]);
export const SUPPLIER_BILL_TRANSITIONS = Object.freeze({
  draft: Object.freeze(["pending_approval", "unpaid", "disputed"]),
  pending_approval: Object.freeze(["unpaid", "disputed"]),
  unpaid: Object.freeze(["partially_paid", "paid", "disputed", "scheduled"]),
  partially_paid: Object.freeze(["partially_paid", "paid", "disputed"]),
  scheduled: Object.freeze(["partially_paid", "paid", "disputed"]),
  paid: Object.freeze([]),
  disputed: Object.freeze([])
});
export const ACCOUNTING_JOURNAL_STATUSES = Object.freeze(["draft", "posted"]);
export const ACCOUNTING_JOURNAL_TRANSITIONS = Object.freeze({
  draft: Object.freeze(["posted"]),
  posted: Object.freeze([])
});
