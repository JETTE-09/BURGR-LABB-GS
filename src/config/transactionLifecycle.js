// Domain-specific lifecycle contracts. Do not collapse distinct business
// workflows into one universal status enum.
export const ORDER_STATUSES = Object.freeze(["new", "preparing", "ready", "completed", "cancelled"]);
export const ORDER_TRANSITIONS = Object.freeze({
  new: Object.freeze(["preparing", "cancelled"]),
  preparing: Object.freeze(["ready", "cancelled"]),
  ready: Object.freeze(["completed", "cancelled"]),
  completed: Object.freeze([]),
  cancelled: Object.freeze([])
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
