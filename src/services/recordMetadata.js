import { buildRecordScope } from "../config/recordSchema.js";
import { requireActorUid, requireTimestamp } from "./recordValidation.js";

export function buildRecordMetadata({
  actorUid, timestamp, existing = null, branchId, branchName, branch, branchCode
}) {
  const actor = requireActorUid(actorUid);
  requireTimestamp(timestamp, "Record metadata timestamp");
  return {
    ...buildRecordScope({ branchId, branchName, branch, branchCode }),
    createdAt: existing?.createdAt ?? timestamp,
    createdBy: existing?.createdBy || actor,
    updatedAt: timestamp,
    updatedBy: actor
  };
}
