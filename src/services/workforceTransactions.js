import {
  collection, doc, runTransaction, serverTimestamp
} from "firebase/firestore";

const attendanceStatus = {
  clock_in: "working",
  break_start: "break",
  break_end: "working",
  clock_out: "out"
};

const attendanceTransitions = {
  out: ["clock_in"],
  working: ["break_start", "clock_out"],
  break: ["break_end"]
};

export const payrollTransitions = {
  "Draft": ["Review Exceptions", "Approved"],
  "Review Exceptions": ["Draft", "Approved"],
  "Approved": ["Review Exceptions", "Paid"],
  "Paid": []
};

export async function recordAttendanceTransaction({
  db, store, employeeUid, employeeName, type, note = "", actorUid, metadata = {}
}) {
  if (!employeeUid || !actorUid || employeeUid !== actorUid) {
    throw new Error("Attendance can only be recorded by the signed-in employee.");
  }
  if (!Object.hasOwn(attendanceStatus, type)) {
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

    if (!attendanceTransitions[current]?.includes(type)) {
      throw new Error(`Cannot record ${type.replaceAll("_", " ")} while status is ${current}.`);
    }

    const next = attendanceStatus[type];
    tx.set(eventRef, {
      employeeUid, employeeName: employeeName || employeeUid,
      type, note: String(note).trim(), ...metadata,
      clientTimestamp: metadata.clientTimestamp || new Date().toISOString(),
      sourceDevice: metadata.sourceDevice || "EMPLOYEE_APP",
      createdAt: serverTimestamp()
    });

    tx.set(stateRef, {
      employeeUid,
      status: next,
      lastEventId: eventRef.id,
      lastEventType: type,
      ...(type === "break_start" ? { breakStartedAt: metadata.clientTimestamp || new Date().toISOString(), breakKind: metadata.breakKind || "unpaid_meal", breakAllowedMinutes: Number(metadata.breakAllowedMinutes || 60) } : {}),
      ...(type === "break_end" ? { lastBreakEndedAt: metadata.clientTimestamp || new Date().toISOString(), lastBreakKind: metadata.breakKind || "unpaid_meal", lastBreakMinutes: Number(metadata.breakMinutes || 0) } : {}),
      updatedAt: serverTimestamp()
    });

    return { eventId: eventRef.id, status: next };
  });
}

export async function updatePayrollStatusTransaction({
  db, store, runId, status, actorUid
}) {
  if (!runId || !actorUid || !Object.hasOwn(payrollTransitions, status)) {
    throw new Error("Invalid payroll status request.");
  }

  const ref = doc(db, `stores/${store}/workforce/payroll/runs/${runId}`);

  return runTransaction(db, async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error("Payroll run not found.");

    const current = snap.data().status || "Draft";
    if (current === status) return "unchanged";
    if (!payrollTransitions[current]?.includes(status)) {
      throw new Error(`Payroll cannot move from ${current} to ${status}.`);
    }

    const update = {
      status,
      updatedAt: serverTimestamp(),
      updatedBy: actorUid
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
    const data = {
      ...profile,
      active: existing ? existing.active === true : !["Resigned", "Terminated"].includes(profile.employmentStatus),
      createdAt: existing?.createdAt || now,
      createdBy: existing?.createdBy || actorUid,
      updatedAt: now,
      updatedBy: actorUid
    };

    tx.set(ref, data, { merge: true });
    const auditRef = doc(collection(db, `stores/${store}/auditLogs`));
    const auditFields = ["employeeId","displayName","employmentStatus","role","payType","baseRate","permissions","governmentIds","payout","payMultipliers","stationTags","compliance","shiftMeal"];
    const oldValue = existing ? Object.fromEntries(auditFields.filter(k => existing[k] !== undefined).map(k => [k, existing[k]])) : null;
    const newValue = Object.fromEntries(auditFields.filter(k => data[k] !== undefined).map(k => [k, data[k]]));
    tx.set(auditRef, {
      actorUid, action: existing ? "employee_profile_updated" : "employee_profile_created",
      targetUid: employeeUid, old_value: oldValue, new_value: newValue,
      reason: "Employee profile save", timestamp: now, createdAt: now
    });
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
      updatedAt: serverTimestamp(),
      updatedBy: actorUid
    });
    return active ? "active" : "inactive";
  });
}
