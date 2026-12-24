import test from "node:test";
import assert from "node:assert/strict";
import { buildApprovedTimecards, summarizePayrollTimecards } from "../src/services/payrollEngine.js";

const ts = value => ({ toDate: () => new Date(value) });
test("timecards exclude unpaid meal breaks and hold unapproved overtime", () => {
  const attendance = [
    { employeeUid:"e1", type:"clock_in", createdAt:ts("2026-12-01T08:00:00Z") },
    { employeeUid:"e1", type:"break_start", breakKind:"unpaid_meal", createdAt:ts("2026-12-01T12:00:00Z") },
    { employeeUid:"e1", type:"break_end", breakKind:"unpaid_meal", createdAt:ts("2026-12-01T13:00:00Z") },
    { employeeUid:"e1", type:"clock_out", createdAt:ts("2026-12-01T18:00:00Z") }
  ];
  const members=[{uid:"e1",displayName:"Crew",payType:"hourly",baseRate:100,payMultipliers:{overtime:1.25}}];
  const rows=buildApprovedTimecards({attendance,members,periodStart:"2026-12-01",periodEnd:"2026-12-01"});
  assert.equal(rows[0].hours,9);
  assert.equal(rows[0].regularHours,8);
  assert.equal(rows[0].payableOvertimeHours,0);
  assert.equal(rows[0].unapprovedOvertimeHours,1);
  rows[0].reviewStatus="Approved";
  const summary=summarizePayrollTimecards(rows)[0];
  assert.equal(summary.grossTimePay,800);
});
test("approved overtime uses the employee overtime multiplier", () => {
  const attendance=[
    {employeeUid:"e1",type:"clock_in",createdAt:ts("2026-12-01T08:00:00Z")},
    {employeeUid:"e1",type:"clock_out",createdAt:ts("2026-12-01T18:00:00Z")}
  ];
  const members=[{uid:"e1",payType:"hourly",baseRate:100,payMultipliers:{overtime:1.25}}];
  const reviews=[{key:"e1_2026-12-01",status:"Approved",overtimeApproved:true}];
  const rows=buildApprovedTimecards({attendance,reviews,members,periodStart:"2026-12-01",periodEnd:"2026-12-01"});
  const summary=summarizePayrollTimecards(rows)[0];
  assert.equal(summary.approvedOvertimeHours,2);
  assert.equal(summary.overtimePay,250);
});
