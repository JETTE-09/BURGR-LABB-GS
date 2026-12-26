import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc } from "firebase/firestore";
import {
  openCashDrawerTransaction, recordCashMovement, createXReading,
  closeCashShiftTransaction, createZReading, recordCashTender
} from "../src/services/financeTransactions.js";

const projectId="burgr-labb-gs",store="burgr-labb";
let env,db;
before(async()=>{
  env=await initializeTestEnvironment({projectId,firestore:{host:"127.0.0.1",port:8080,rules:fs.readFileSync("firestore.rules","utf8")}});
  await env.withSecurityRulesDisabled(async ctx=>{
    await setDoc(doc(ctx.firestore(),`stores/${store}/members/manager`),{
      active:true,role:"manager",
      permissions:{finance:{read:true,write:true},sales:{read:true,write:true},admin:{auditRead:true}}
    });
  });
  db=env.authenticatedContext("manager").firestore();
});
after(async()=>{await env?.cleanup();});

test("cash shift enforces terminal lock and validates opening float",async()=>{
  const id=await openCashDrawerTransaction({db,store,drawerName:"Main Drawer",cashierName:"Manager",terminalId:"terminal-a",actorUid:"manager",openingCounts:{1000:1,500:1},openingFloat:1500,businessDate:"2026-12-25",branchName:"Main Branch"});
  const opened=(await getDoc(doc(db,`stores/${store}/finance/cashSessions/records/${id}`))).data();
  assert.equal(opened.branchId,"main-branch");
  assert.equal(opened.branchName,"Main Branch");
  assert.equal(opened.createdBy,"manager");
  assert.equal(opened.updatedBy,"manager");
  assert.ok(opened.createdAt);
  await assert.rejects(()=>openCashDrawerTransaction({db,store,drawerName:"Main Drawer",cashierName:"Other",terminalId:"terminal-a",actorUid:"manager",openingFloat:1000}),/active cashier shift/);
  await assert.rejects(()=>openCashDrawerTransaction({db,store,drawerName:"Main Drawer",cashierName:"Other",terminalId:"terminal-b",actorUid:"manager",openingCounts:{500:1},openingFloat:500,previousLeftInDrawer:1000}),/Manager approval/);
  await closeCashShiftTransaction({db,store,sessionId:id,closingCounts:{1000:1,500:1},actualCash:1500,actorUid:"manager",terminalId:"terminal-a"});
  const closed=(await getDoc(doc(db,`stores/${store}/finance/cashSessions/records/${id}`))).data();
  assert.equal(closed.updatedBy,"manager");
  assert.ok(closed.updatedAt);
  assert.ok(id);
});

test("cash movements, X reading, blind close and Z lock are transactional",async()=>{
  const shiftId=await openCashDrawerTransaction({db,store,drawerName:"Front",cashierName:"Manager",terminalId:"terminal-b",actorUid:"manager",openingCounts:{1000:1},openingFloat:1000,businessDate:"2026-12-25"});
  await recordCashMovement({db,store,shiftId,type:"pay_in",amount:200,reason:"Change fund",actorUid:"manager",terminalId:"terminal-b"});
  const xId=await createXReading({db,store,shiftId,actorUid:"manager",terminalId:"terminal-b",totals:{grossSales:500,netSales:500}});
  const x=(await getDoc(doc(db,`stores/${store}/finance/cashReadings/records/${xId}`))).data();
  assert.equal(x.expectedDrawerCash,1200);
  assert.equal(x.createdBy,"manager");
  assert.equal(x.updatedBy,"manager");
  assert.ok(x.createdAt);
  const close=await closeCashShiftTransaction({db,store,sessionId:shiftId,closingCounts:{1000:1,200:1},actualCash:1200,actorUid:"manager",terminalId:"terminal-b"});
  assert.deepEqual(close,{actualCash:1200,expectedCash:1200,cashVariance:0});
  const z=await createZReading({db,store,businessDate:"2026-12-25",actorUid:"manager",totals:{cashTendered:1500,cashRefunds:0},retainedFloat:500,safeDeposit:1000});
  assert.equal(z.zLabel,"Z-0001");
  await assert.rejects(()=>createZReading({db,store,businessDate:"2026-12-25",actorUid:"manager",totals:{cashTendered:1500},retainedFloat:500,safeDeposit:1000}),/already been issued/);
});

test("blind close computes shortage and blocks Z while a shift is open",async()=>{
  const shiftId=await openCashDrawerTransaction({db,store,drawerName:"Bar",cashierName:"Manager",terminalId:"terminal-c",actorUid:"manager",openingFloat:1000,businessDate:"2026-12-26"});
  await assert.rejects(()=>createZReading({db,store,businessDate:"2026-12-26",actorUid:"manager",totals:{cashTendered:1000},retainedFloat:1000}),/Close every cashier shift/);
  const close=await closeCashShiftTransaction({db,store,sessionId:shiftId,closingCounts:{500:1,100:4},actualCash:900,actorUid:"manager",terminalId:"terminal-c"});
  assert.equal(close.cashVariance,-100);
});

test("POS cash tender is idempotent and updates the active drawer once",async()=>{
  const shiftId=await openCashDrawerTransaction({db,store,drawerName:"POS",cashierName:"Manager",terminalId:"terminal-pos",actorUid:"manager",openingFloat:500,businessDate:"2026-12-27"});
  const first=await recordCashTender({db,store,shiftId,orderId:"order-100",cashTendered:150,actorUid:"manager",terminalId:"terminal-pos"});
  const second=await recordCashTender({db,store,shiftId,orderId:"order-100",cashTendered:150,actorUid:"manager",terminalId:"terminal-pos"});
  assert.equal(first,second);
  const session=(await getDoc(doc(db,`stores/${store}/finance/cashSessions/records/${shiftId}`))).data();
  assert.equal(session.cashSales,150);
  assert.equal(session.updatedBy,"manager");
  assert.ok(session.updatedAt);
  const movement=(await getDoc(doc(db,`stores/${store}/finance/cashMovements/records/${first}`))).data();
  assert.equal(movement.createdBy,"manager");
  assert.equal(movement.updatedBy,"manager");
  assert.ok(movement.createdAt);
  const close=await closeCashShiftTransaction({db,store,sessionId:shiftId,actualCash:650,actorUid:"manager",terminalId:"terminal-pos"});
  assert.equal(close.expectedCash,650);
});
