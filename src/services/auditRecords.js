import { buildRecordScope } from "../config/recordSchema.js";

const OPTIONAL_AUDIT_FIELDS = Object.freeze([
  "terminalId", "shiftId", "managerApprovalId", "oldValue", "newValue",
  "actorEmail", "summary", "exportFormat", "exportedEventCount", "customerId", "accountId", "accountName", "amount", "method", "reference", "reason", "actor", "userId", "timestamp", "transactionId", "action_type", "from_table_id", "to_table_id", "order_ids", "original_receipt_id", "receipt_id", "reprint_count", "approver_manager_id", "output", "server_timestamp"
]);

export function buildAuditRecord({
  action, entityType, entityId, actorUid, sourceModule, createdAt,
  details = {}, branchId, branchName, branch, branchCode, ...optional
}) {
  if (![action, entityType, entityId, actorUid, sourceModule].every(value => typeof value === "string" && value.trim())) {
    throw new Error("Audit records require action, entity type, entity ID, actor UID, and source module.");
  }
  if (createdAt === undefined || createdAt === null) {
    throw new Error("Audit records require a creation timestamp.");
  }
  const record = {
    ...buildRecordScope({ branchId, branchName, branch, branchCode }),
    action: action.trim(),
    entityType: entityType.trim(),
    entityId: entityId.trim(),
    actorUid: actorUid.trim(),
    createdBy: actorUid.trim(),
    sourceModule: sourceModule.trim(),
    details: details && typeof details === "object" ? details : {},
    createdAt
  };
  for (const field of OPTIONAL_AUDIT_FIELDS) {
    if (Object.hasOwn(optional, field) && optional[field] !== undefined) record[field] = optional[field];
  }
  return record;
}
