import { addDoc, collection, doc, getDoc, serverTimestamp } from "firebase/firestore";
import { auth } from "../firebase";

const STORE = "burgr-labb";
const localBusinessDate = (date = new Date()) => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(date);
  return Object.fromEntries(parts.map(part => [part.type, part.value]));
};
const dateKey = date => {
  const p = localBusinessDate(date);
  return `${p.year}-${p.month}-${p.day}`;
};

export async function recordAuditEvent(db, event = {}) {
  const actor = auth.currentUser;
  if (!actor) throw new Error("An authenticated actor is required for audit logging.");
  const memberSnap = await getDoc(doc(db, "stores", STORE, "members", actor.uid));
  const member = memberSnap.exists() ? memberSnap.data() : {};
  const clientDate = new Date();
  const payload = {
    schemaVersion: 1,
    actorUid: actor.uid,
    actorEmail: actor.email || "",
    actorRoleAtTime: member.role || "unknown",
    approverManagerId: event.approverManagerId || null,
    module: String(event.module || "SYSTEM").toUpperCase(),
    actionCode: event.actionCode || "system.event",
    severity: event.severity || "INFO",
    targetRecordId: event.targetRecordId || null,
    entityType: event.entityType || event.module || "system",
    entityId: event.targetRecordId || null,
    summary: event.summary || event.actionCode || "System event",
    oldValue: event.oldValue ?? null,
    newValue: event.newValue ?? null,
    reasonCode: event.reasonCode || null,
    freeTextNote: event.freeTextNote || null,
    branchId: event.branchId || member.branch || "default",
    terminalId: event.terminalId || "Web-Admin",
    ipAddress: null,
    businessDate: event.businessDate || dateKey(clientDate),
    clientTimestamp: clientDate.toISOString(),
    createdAt: serverTimestamp(),
    serverTimestamp: serverTimestamp(),
    source: event.source || "client",
    metadata: event.metadata || {}
  };
  return addDoc(collection(db, "stores", STORE, "auditLogs"), payload);
}

export const AUDIT_RETENTION_NOTE =
  "Client events use Firestore server timestamps and Asia/Manila business dates. Client IP, trusted terminal identity, offline queue attestation, cryptographic hash chaining and retention archival require a trusted backend.";
