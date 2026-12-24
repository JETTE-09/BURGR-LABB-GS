import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { doc, setDoc, getDoc, getDocs, collection, query, where } from "firebase/firestore";
import {
  openCashDrawerTransaction,
  closeCashDrawerTransaction
} from "../src/services/financeTransactions.js";
import {
  recordAttendanceTransaction,
  updatePayrollStatusTransaction
} from "../src/services/workforceTransactions.js";

const projectId = "burgr-labb-gs";
const store = "burgr-labb";
const base = `stores/${store}`;
let env;
let seq = 0;

const permissions = Object.fromEntries(
  ["sales","kitchen","guests","inventory","purchasing","finance","workforce","admin"]
    .map(x => [x, { read:true, write:true, manage:true, auditRead:true }])
);

before(async () => {
  env = await initializeTestEnvironment({
    projectId,
    firestore: {
      host:"127.0.0.1",
      port:8080,
      rules:fs.readFileSync("firestore.rules","utf8")
    }
  });

  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db,`${base}/members/phase3-manager`), {
      active:true, role:"manager", permissions
    });
    await setDoc(doc(db,`${base}/members/phase3-employee`), {
      active:true, role:"staff",
      permissions:{workforce:{read:false,write:false}}
    });
    await setDoc(doc(db,`${base}/members/phase3-owner`), {
      active:true, role:"owner"
    });
  });
});

after(async () => { await env?.cleanup(); });

const managerDb = () => env.authenticatedContext("phase3-manager").firestore();
const employeeDb = () => env.authenticatedContext("phase3-employee").firestore();
const ownerDb = () => env.authenticatedContext("phase3-owner").firestore();

test("only one simultaneous session can open for the same named drawer", async () => {
  const db = managerDb();
  const args = {
    db, store, drawerName:"Main Till", cashierName:"Test Cashier",
    openingCounts:{}, openingFloat:500, actorUid:"phase3-manager"
  };

  const results = await Promise.allSettled([
    openCashDrawerTransaction(args),
    openCashDrawerTransaction({...args,drawerName:"  MAIN   TILL "})
  ]);

  assert.equal(results.filter(x => x.status === "fulfilled").length, 1);
  assert.equal(results.filter(x => x.status === "rejected").length, 1);

  const sessions = await getDocs(collection(db,`${base}/finance/cashSessions/records`));
  assert.equal(sessions.size,1);
});

test("different named drawers can be open simultaneously", async () => {
  const db = managerDb();
  const common = {
    db, store, cashierName:"Test Cashier",
    openingCounts:{}, openingFloat:0, actorUid:"phase3-manager"
  };

  const ids = await Promise.all([
    openCashDrawerTransaction({...common,drawerName:"Front Till"}),
    openCashDrawerTransaction({...common,drawerName:"Kitchen Till"})
  ]);

  assert.equal(ids.length,2);
  assert.notEqual(ids[0],ids[1]);
});

test("closing releases a drawer lock so it can be reopened", async () => {
  const db = managerDb();
  const args = {
    db, store, drawerName:"Reopen Test", cashierName:"Test Cashier",
    openingCounts:{}, openingFloat:100, actorUid:"phase3-manager"
  };

  const firstId = await openCashDrawerTransaction(args);
  await closeCashDrawerTransaction({
    db, store, sessionId:firstId, drawerName:args.drawerName,
    closingCounts:{}, closingFloat:100, actorUid:"phase3-manager"
  });

  assert.equal((await getDoc(doc(db,`${base}/finance/cashSessions/records/${firstId}`))).data().status,"closed");

  const secondId = await openCashDrawerTransaction(args);
  assert.notEqual(firstId,secondId);
});

test("attendance follows clock-in, break, break-end and clock-out transitions", async () => {
  const db = employeeDb();
  const args = {
    db, store, employeeUid:"phase3-employee",
    employeeName:"Test Employee", actorUid:"phase3-employee"
  };

  const steps = [
    ["clock_in","working"],
    ["break_start","break"],
    ["break_end","working"],
    ["clock_out","out"]
  ];

  for (const [type,status] of steps) {
    const result = await recordAttendanceTransaction({...args,type});
    assert.equal(result.status,status);
  }

  const state = await getDoc(doc(db,`${base}/workforce/attendanceState/records/phase3-employee`));
  assert.equal(state.data().status,"out");

  const events = await getDocs(query(collection(db,`${base}/workforce/attendance/records`),where("employeeUid","==","phase3-employee")));
  assert.equal(events.size,4);
});

test("attendance rejects invalid transitions and another user's identity", async () => {
  const db = employeeDb();
  const args = {
    db, store, employeeUid:"phase3-employee",
    employeeName:"Test Employee", actorUid:"phase3-employee"
  };

  await assert.rejects(
    () => recordAttendanceTransaction({...args,type:"clock_out"}),
    /Cannot record/
  );

  await assert.rejects(
    () => recordAttendanceTransaction({...args,actorUid:"someone-else",type:"clock_in"}),
    /signed-in employee/
  );
});

test("payroll allows valid approval and payment transitions only", async () => {
  const db = ownerDb();
  const runId = `phase3-payroll-${++seq}`;

  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(),`${base}/workforce/payroll/runs/${runId}`), {
      status:"Draft", grossPay:1000, deductions:0, netPay:1000
    });
  });

  assert.equal(await updatePayrollStatusTransaction({
    db,store,runId,status:"Approved",actorUid:"phase3-owner"
  }),"Approved");

  assert.equal(await updatePayrollStatusTransaction({
    db,store,runId,status:"Paid",actorUid:"phase3-owner"
  }),"Paid");

  await assert.rejects(
    () => updatePayrollStatusTransaction({
      db,store,runId,status:"Draft",actorUid:"phase3-owner"
    }),
    /cannot move/
  );

  const run = await getDoc(doc(db,`${base}/workforce/payroll/runs/${runId}`));
  assert.equal(run.data().status,"Paid");
  assert.ok(run.data().approvedAt);
  assert.ok(run.data().paidAt);
});

test("non-owner cannot change payroll status", async () => {
  const runId = `phase3-denied-${++seq}`;

  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(),`${base}/workforce/payroll/runs/${runId}`), {
      status:"Draft"
    });
  });

  await assert.rejects(
    () => updatePayrollStatusTransaction({
      db:managerDb(),store,runId,status:"Approved",actorUid:"phase3-manager"
    })
  );
});
