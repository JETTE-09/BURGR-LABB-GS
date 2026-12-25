import { buildRecordScope } from "../config/recordSchema.js";

export function buildRecordMetadata({
  actorUid, timestamp, existing = null, branchId, branchName, branch, branchCode
}) {
  const actor = String(actorUid || "").trim();
  if (!actor) throw new Error("Record metadata requires an actor UID.");
  if (timestamp === undefined || timestamp === null) {
    throw new Error("Record metadata requires a timestamp.");
  }
  return {
    ...buildRecordScope({ branchId, branchName, branch, branchCode }),
    createdAt: existing?.createdAt ?? timestamp,
    createdBy: existing?.createdBy || actor,
    updatedAt: timestamp,
    updatedBy: actor
  };
}
