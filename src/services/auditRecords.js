import { buildRecordScope } from "../config/recordSchema.js";
import { requireActorUid, requireText, requireTimestamp } from "./recordValidation.js";

const OPTIONAL_AUDIT_FIELDS = Object.freeze([
  "terminalId", "shiftId", "managerApprovalId", "oldValue", "newValue",
  "actorEmail", "summary", "exportFormat", "exportedEventCount", "customerId", "accountId", "accountName", "amount", "method", "reference", "reason", "actor", "userId", "timestamp", "transactionId", "action_type", "from_table_id", "to_table_id", "order_ids", "original_receipt_id", "receipt_id", "reprint_count", "approver_manager_id", "output", "server_timestamp"
]);

export function buildAuditRecord({
  action, entityType, entityId, actorUid, sourceModule, createdAt,
  details = {}, branchId, branchName, branch, branchCode, ...optional
}) {
  const cleanAction = requireText(action, "Audit action");
  const cleanEntityType = requireText(entityType, "Audit entity type");
  const cleanEntityId = requireText(entityId, "Audit entity ID");
  const actor = requireActorUid(actorUid);
  const cleanSourceModule = requireText(sourceModule, "Audit source module");
  requireTimestamp(createdAt, "Audit creation timestamp");
  const record = {
    ...buildRecordScope({ branchId, branchName, branch, branchCode }),
    action: cleanAction,
    entityType: cleanEntityType,
    entityId: cleanEntityId,
    actorUid: actor,
    createdBy: actor,
    sourceModule: cleanSourceModule,
    details: details && typeof details === "object" ? details : {},
    createdAt
  };
  for (const field of OPTIONAL_AUDIT_FIELDS) {
    if (Object.hasOwn(optional, field) && optional[field] !== undefined) record[field] = optional[field];
  }
  return record;
}
