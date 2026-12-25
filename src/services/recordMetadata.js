export function buildRecordMetadata({ actorUid, timestamp, existing = null }) {
  const actor = String(actorUid || "").trim();
  if (!actor) throw new Error("Record metadata requires an actor UID.");
  if (timestamp === undefined || timestamp === null) {
    throw new Error("Record metadata requires a timestamp.");
  }
  return {
    createdAt: existing?.createdAt ?? timestamp,
    createdBy: existing?.createdBy || actor,
    updatedAt: timestamp,
    updatedBy: actor
  };
}
