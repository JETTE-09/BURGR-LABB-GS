import {
  collection, doc, runTransaction, serverTimestamp
} from "firebase/firestore";
import { resolveBranchIdentity } from "../config/branch.js";
import { assertStoreId } from "../config/store.js";
import { buildAuditRecord } from "./auditRecords.js";
import { buildRecordMetadata } from "./recordMetadata.js";
import { ATTENDANCE_STATUS_BY_EVENT, ATTENDANCE_TRANSITIONS, PAYROLL_TRANSITIONS } from "../config/transactionLifecycle.js";

// Preserve the legacy export consumed by the People & Workforce UI.
export { PAYROLL_TRANSITIONS as payrollTransitions };

function writeWorkforceAudit(tx, db, store, { action, entityType, entityId, actorUid, details = {} }) {
  assertStoreId(store);
  const ref = doc(collection(db, `stores/${store}/auditLogs`));
  tx.set(ref, buildAuditRecord({ action, entityType, entityId, actorUid, details, sourceModule: "workforce", createdAt: serverTimestamp() }));
}

export async function recordAttendanceTransaction({
  db, store, employeeUid, employeeName, type, note = "", actorUid
}) {
  if (!employeeUid || !actorUid || employeeUid !== actorUid) {
    throw new Error("Attendance can only be recorded by the signed-in employee.");
  }
  if (!Object.hasOwn(ATTENDANCE_STATUS_BY_EVENT, type)) {
    throw new Error("Invalid attendance event.");
  }

  const base = `stores/${store}/workforce/attendance`;
  const stateRef = doc(db, `${base}State/records/${employeeUid}`);
  const eventRef = doc(collection(db, `${base}/records`));

  // The transactional state document is authoritative.
  // A missing state means the employee is clocked out.
  return runTransaction(db, async tx => {
    const stateSnap = await tx.get(stateRef);
    const current = stateSnap.exists() ? stateSnap.data().status : "out";

    if (!ATTENDANCE_TRANSITIONS[current]?.includes(type)) {
      throw new Error(`Cannot record ${type.replaceAll("_", " ")} while status is ${current}.`);
    }

    const next = ATTENDANCE_STATUS_BY_EVENT[type];
    const now = serverTimestamp();
    tx.set(eventRef, {
      employeeUid, employeeName: employeeName || employeeUid,
      type, note: String(note).trim(), actorUid,
      ...buildRecordMetadata({ actorUid, timestamp: now })
    });

    tx.set(stateRef, {
      employeeUid,
      status: next,
      lastEventId: eventRef.id,
      lastEventType: type,
      ...buildRecordMetadata({ actorUid, timestamp: now, existing: stateSnap.exists() ? stateSnap.data() : null })
    });
    writeWorkforceAudit(tx, db, store, { action: "attendance_event_recorded", entityType: "attendance_event", entityId: eventRef.id, actorUid, details: { employeeUid, type, status: next } });

    return { eventId: eventRef.id, status: next };
  });
}

export async function updatePayrollStatusTransaction({
  db, store, runId, status, actorUid
}) {
  if (!runId || !actorUid || !Object.hasOwn(PAYROLL_TRANSITIONS, status)) {
    throw new Error("Invalid payroll status request.");
  }

  const ref = doc(db, `stores/${store}/workforce/payroll/runs/${runId}`);

  return runTransaction(db, async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error("Payroll run not found.");

    const current = snap.data().status || "Draft";
    if (current === status) return "unchanged";
    if (!PAYROLL_TRANSITIONS[current]?.includes(status)) {
      throw new Error(`Payroll cannot move from ${current} to ${status}.`);
    }

    const now = serverTimestamp();
    const update = {
      status,
      ...buildRecordMetadata({ actorUid, timestamp: now, existing: snap.data() })
    };

    if (status === "Approved") {
      update.approvedAt = serverTimestamp();
      update.approvedBy = actorUid;
    }
    if (status === "Paid") {
      update.paidAt = serverTimestamp();
      update.paidBy = actorUid;
    }

    tx.update(ref, update);
    writeWorkforceAudit(tx, db, store, { action: "payroll_status_changed", entityType: "payroll_run", entityId: runId, actorUid, details: { from: current, to: status } });
    return status;
  });
}

export async function saveEmployeeProfileTransaction({
  db, store, employeeUid, actorUid, profile
}) {
  if (!employeeUid || !actorUid || !profile) {
    throw new Error("Employee profile details are incomplete.");
  }

  const ref = doc(db, `stores/${store}/members/${employeeUid}`);

  return runTransaction(db, async tx => {
    const snap = await tx.get(ref);
    const existing = snap.exists() ? snap.data() : null;

    if (existing?.role === "owner") {
      throw new Error("The owner profile cannot be changed through staff management.");
    }

    const now = serverTimestamp();
    const branch = resolveBranchIdentity({
      branchId: existing?.branchId,
      branchName: profile.branchName || profile.branch,
      branchCode: profile.branchCode
    });
    const data = {
      ...profile,
      ...(branch ? { branchId: branch.branchId, branchName: branch.branchName, branch: branch.branchName } : {}),
      active: existing ? existing.active === true : !["Resigned", "Terminated"].includes(profile.employmentStatus),
      ...buildRecordMetadata({ actorUid, timestamp: now, existing })
    };

    tx.set(ref, data, { merge: true });
    writeWorkforceAudit(tx, db, store, { action: existing ? "employee_profile_updated" : "employee_profile_created", entityType: "employee", entityId: employeeUid, actorUid, details: { changedFields: Object.keys(profile), branchId: branch?.branchId || null } });
    return "saved";
  });
}

export async function setEmployeeActiveTransaction({
  db, store, employeeUid, actorUid, active
}) {
  if (!employeeUid || !actorUid || typeof active !== "boolean") {
    throw new Error("Invalid employee status request.");
  }

  const ref = doc(db, `stores/${store}/members/${employeeUid}`);

  return runTransaction(db, async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error("Employee profile not found.");

    const member = snap.data();
    if (member.role === "owner") throw new Error("The owner account cannot be deactivated.");
    if (active && ["Resigned", "Terminated"].includes(member.employmentStatus)) {
      throw new Error("Update the employment status before reactivating this account.");
    }
    if (member.active === active) return "unchanged";

    tx.update(ref, {
      active,
      ...buildRecordMetadata({ actorUid, timestamp: serverTimestamp(), existing: member })
    });
    writeWorkforceAudit(tx, db, store, { action: active ? "employee_activated" : "employee_deactivated", entityType: "employee", entityId: employeeUid, actorUid, details: { active } });
    return active ? "active" : "inactive";
  });
}
