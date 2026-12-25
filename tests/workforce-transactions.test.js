import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { collection, doc, getDoc, getDocs, setDoc } from "firebase/firestore";
import {
  recordAttendanceTransaction, updatePayrollStatusTransaction, saveEmployeeProfileTransaction
} from "../src/services/workforceTransactions.js";

const projectId = "burgr-labb-gs";
const store = "burgr-labb";
const root = `stores/${store}`;
let env;

before(async () => {
  env = await initializeTestEnvironment({
    projectId,
    firestore: { host: "127.0.0.1", port: 8080, rules: fs.readFileSync("firestore.rules", "utf8") }
  });
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await setDoc(doc(db, `${root}/members/workforce-employee`), { active: true, role: "cashier" });
    await setDoc(doc(db, `${root}/members/workforce-owner`), { active: true, role: "owner" });
    await setDoc(doc(db, `${root}/workforce/payroll/runs/payroll-a`), { status: "Draft" });
  });
});

after(async () => { await env?.cleanup(); });

test("attendance events and state share actor metadata and create an audit event", async () => {
  const db = env.authenticatedContext("workforce-employee").firestore();
  const result = await recordAttendanceTransaction({
    db, store, employeeUid: "workforce-employee", employeeName: "Employee",
    type: "clock_in", actorUid: "workforce-employee"
  });
  const event = (await getDoc(doc(db, `${root}/workforce/attendance/records/${result.eventId}`))).data();
  const state = (await getDoc(doc(db, `${root}/workforce/attendanceState/records/workforce-employee`))).data();
  assert.equal(event.actorUid, "workforce-employee");
  assert.equal(event.createdBy, "workforce-employee");
  assert.ok(event.createdAt);
  assert.ok(event.updatedAt);
  assert.equal(event.updatedBy, "workforce-employee");
  assert.equal(state.createdBy, "workforce-employee");
  assert.equal(state.updatedBy, "workforce-employee");
  assert.ok(state.createdAt);
  assert.ok(state.updatedAt);
  assert.equal(state.status, "working");
  const auditDb = env.authenticatedContext("workforce-owner").firestore();
  const logs = await getDocs(collection(auditDb, `${root}/auditLogs`));
  assert.ok(logs.docs.some(item => item.data().action === "attendance_event_recorded" && item.data().entityId === result.eventId));
});

test("payroll lifecycle updates create a consistent audit event", async () => {
  const db = env.authenticatedContext("workforce-owner").firestore();
  assert.equal(await updatePayrollStatusTransaction({
    db, store, runId: "payroll-a", status: "Approved", actorUid: "workforce-owner"
  }), "Approved");
  const payroll = (await getDoc(doc(db, `${root}/workforce/payroll/runs/payroll-a`))).data();
  assert.equal(payroll.updatedBy, "workforce-owner");
  assert.equal(payroll.createdBy, "workforce-owner");
  assert.ok(payroll.createdAt);
  assert.ok(payroll.updatedAt);
  assert.equal(payroll.approvedBy, "workforce-owner");
  const logs = await getDocs(collection(db, `${root}/auditLogs`));
  assert.ok(logs.docs.some(item => item.data().action === "payroll_status_changed" && item.data().entityId === "payroll-a"));
});

test("employee profile branch identity is persisted with a stable ID", async () => {
  const db = env.authenticatedContext("workforce-owner").firestore();
  await saveEmployeeProfileTransaction({
    db, store, employeeUid: "workforce-new-staff", actorUid: "workforce-owner",
    profile: { displayName: "New Staff", role: "cashier", branch: "Main Branch", employmentStatus: "Probationary" }
  });
  const employee = (await getDoc(doc(db, `${root}/members/workforce-new-staff`))).data();
  assert.equal(employee.branchId, "main-branch");
  assert.equal(employee.branchName, "Main Branch");
  assert.equal(employee.branch, "Main Branch");
});
