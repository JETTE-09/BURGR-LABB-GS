const OPTIONAL_AUDIT_FIELDS = Object.freeze([
  "terminalId", "shiftId", "managerApprovalId", "oldValue", "newValue",
  "actorEmail", "sourceModule", "summary", "exportFormat", "exportedEventCount", "customerId", "accountId", "accountName", "amount", "method", "reference", "reason", "actor", "userId", "timestamp"
]);

export function buildAuditRecord({
  action, entityType, entityId, actorUid, createdAt, details = {}, ...optional
}) {
  if (![action, entityType, entityId, actorUid].every(value => typeof value === "string" && value.trim())) {
    throw new Error("Audit records require action, entity type, entity ID, and actor UID.");
  }
  if (createdAt === undefined || createdAt === null) {
    throw new Error("Audit records require a creation timestamp.");
  }
  const record = {
    action: action.trim(),
    entityType: entityType.trim(),
    entityId: entityId.trim(),
    actorUid: actorUid.trim(),
    details: details && typeof details === "object" ? details : {},
    createdAt,
    schemaVersion: 1
  };
  for (const field of OPTIONAL_AUDIT_FIELDS) {
    if (Object.hasOwn(optional, field) && optional[field] !== undefined) record[field] = optional[field];
  }
  return record;
}
