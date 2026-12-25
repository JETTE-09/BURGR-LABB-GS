import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { initializeTestEnvironment, assertFails, assertSucceeds } from "@firebase/rules-unit-testing";
import { collection, doc, getDoc, setDoc, updateDoc } from "firebase/firestore";
import { postSaleToLedger, appendLedgerCorrection } from "../src/services/salesLedgerTransactions.js";

const projectId="burgr-labb-gs", store="burgr-labb";
let env, db;
before(async()=>{
  env=await initializeTestEnvironment({projectId,firestore:{host:"127.0.0.1",port:8080,rules:fs.readFileSync("firestore.rules","utf8")}});
  await env.withSecurityRulesDisabled(async ctx=>{
    const admin=ctx.firestore();
    await setDoc(doc(admin,`stores/${store}/members/manager`),{
      active:true,role:"manager",
      permissions:{finance:{read:true,write:true},sales:{read:true,write:true}}
    });
    await setDoc(doc(admin,`stores/${store}/sales/sale-ledger-1`),{
      orderNumber:"BL-LEDGER1",status:"completed",createdBy:"manager",
      createdAt:new Date("2026-12-25T15:58:00Z"),serviceType:"Dine-in",
      tableNumber:"T1",guestId:"guest-1",customerName:"Walk-in",
      items:[{id:"classic-burger",name:"Classic Burger",price:50,quantity:2,
        recipe:[{ingredientId:"patty",ingredientName:"Beef patty",quantity:1,unitCost:18,unit:"piece"}]}],
      subtotal:100,discountAmount:0,total:100
    });
    await setDoc(doc(admin,`stores/${store}/sales/sale-ledger-2`),{
      orderNumber:"BL-LEDGER2",status:"completed",createdBy:"manager",createdAt:new Date(),
      items:[{id:"classic-burger",name:"Classic Burger",price:50,quantity:2,recipe:[]}],
      subtotal:100,discountAmount:0,total:100
    });
    await setDoc(doc(admin,`stores/${store}/finance/cashSessions/records/shift-ledger-1`),{
      status:"open",terminalId:"terminal-1",cashSales:0,businessDate:"2026-12-25"
    });
  });
  db=env.authenticatedContext("manager").firestore();
});
after(async()=>{await env?.cleanup();});

test("posts immutable split-tender sale with price and recipe-cost snapshots",async()=>{
  const posted=await postSaleToLedger({
    db,store,saleId:"sale-ledger-1",actorUid:"manager",terminalId:"terminal-1",
    shiftId:"shift-ledger-1",channel:"Dine-in",
    tenders:[
      {type:"cash",amount:60},
      {type:"gcash",amount:40,referenceNumber:"GC-REF-001",feeAmount:1}
    ]
  });
  assert.equal(posted.documentNumber,"BL-00000001");
  const ledger=(await getDoc(doc(db,`stores/${store}/finance/salesLedger/records/sale-ledger-1`))).data();
  assert.equal(ledger.tenderTotal,100);
  assert.equal(ledger.createdBy,"manager");
  assert.equal(ledger.updatedBy,"manager");
  assert.ok(ledger.createdAt);
  assert.ok(ledger.updatedAt);
  assert.equal(ledger.lines[0].unitPrice,50);
  assert.equal(ledger.lines[0].unitCogs,18);
  assert.equal(ledger.totalCogs,36);
  assert.equal(ledger.tenders.length,2);
  assert.equal(ledger.netExpectedPayout,99);
  const shift=(await getDoc(doc(db,`stores/${store}/finance/cashSessions/records/shift-ledger-1`))).data();
  assert.equal(shift.cashSales,60);
  assert.equal(shift.updatedBy,"manager");
  assert.ok(shift.updatedAt);
  await assert.rejects(()=>postSaleToLedger({
    db,store,saleId:"sale-ledger-1",actorUid:"manager",terminalId:"terminal-1",
    shiftId:"shift-ledger-1",tenders:[{type:"cash",amount:100}]
  }),/already has a posted ledger transaction/);
  await assert.rejects(()=>updateDoc(doc(db,`stores/${store}/finance/salesLedger/records/sale-ledger-1`),{netSales:1}));
});

test("requires e-wallet references and exact tender reconciliation",async()=>{
  await assert.rejects(()=>postSaleToLedger({
    db,store,saleId:"sale-ledger-2",actorUid:"manager",terminalId:"terminal-1",
    tenders:[{type:"gcash",amount:100}]
  }),/reference number is required/);
  await assert.rejects(()=>postSaleToLedger({
    db,store,saleId:"sale-ledger-2",actorUid:"manager",terminalId:"terminal-1",
    tenders:[{type:"cash",amount:99}]
  }),/exactly match/);
});

test("appends a linked correction without changing the original transaction",async()=>{
  const id=await appendLedgerCorrection({
    db,store,transactionId:"sale-ledger-1",type:"refund",amount:25,
    reason:"Customer returned one item",actorUid:"manager",correctionId:"refund-001"
  });
  const correction=(await getDoc(doc(db,`stores/${store}/finance/salesLedger/adjustments/${id}`))).data();
  const original=(await getDoc(doc(db,`stores/${store}/finance/salesLedger/records/sale-ledger-1`))).data();
  assert.equal(correction.transactionId,"sale-ledger-1");
  assert.equal(correction.amount,25);
  assert.equal(correction.createdBy,"manager");
  assert.equal(correction.updatedBy,"manager");
  assert.ok(correction.createdAt);
  assert.ok(correction.updatedAt);
  assert.equal(original.netSales,100);
  await assert.rejects(()=>updateDoc(doc(db,`stores/${store}/finance/salesLedger/adjustments/${id}`),{amount:0}));
});


test("refund corrections are idempotent and cannot cumulatively exceed the original sale",async()=>{
  const repeated=await appendLedgerCorrection({
    db,store,transactionId:"sale-ledger-1",type:"refund",amount:25,
    reason:"Customer returned one item",actorUid:"manager",correctionId:"refund-001"
  });
  assert.equal(repeated,"refund-001");
  await assert.rejects(()=>appendLedgerCorrection({
    db,store,transactionId:"sale-ledger-1",type:"refund",amount:76,
    reason:"Second refund exceeds remaining balance",actorUid:"manager",correctionId:"refund-002"
  }),/Cumulative refunds and credit memos cannot exceed/);
  await assert.rejects(()=>appendLedgerCorrection({
    db,store,transactionId:"sale-ledger-1",type:"refund",amount:26,
    reason:"Conflicting retry",actorUid:"manager",correctionId:"refund-001"
  }),/already used for a different correction/);
});

test("voids must reverse the full sale once and block later refunds",async()=>{
  await postSaleToLedger({
    db,store,saleId:"sale-ledger-2",actorUid:"manager",terminalId:"terminal-1",
    tenders:[{type:"gcash",amount:100,referenceNumber:"GC-REF-VOID"}]
  });
  await assert.rejects(()=>appendLedgerCorrection({
    db,store,transactionId:"sale-ledger-2",type:"void",amount:50,
    reason:"Attempted partial void",actorUid:"manager",correctionId:"void-partial"
  }),/full original net sale/);
  const id=await appendLedgerCorrection({
    db,store,transactionId:"sale-ledger-2",type:"void",amount:100,
    reason:"Duplicate charge / manager approved",actorUid:"manager",correctionId:"void-full"
  });
  assert.equal(id,"void-full");
  assert.equal(await appendLedgerCorrection({
    db,store,transactionId:"sale-ledger-2",type:"void",amount:100,
    reason:"Duplicate charge / manager approved",actorUid:"manager",correctionId:"void-full"
  }),"void-full");
  await assert.rejects(()=>appendLedgerCorrection({
    db,store,transactionId:"sale-ledger-2",type:"refund",amount:10,
    reason:"Refund after void",actorUid:"manager",correctionId:"refund-after-void"
  }),/voided sale cannot receive/);
});

test("payout batches and discrepancy notes use valid append-only collections",async()=>{
  const payout=doc(db,`stores/${store}/finance/salesLedger/payoutBatches/payout-1`);
  await assertSucceeds(setDoc(payout,{
    provider:"GrabFood",batchReference:"GF-2026-001",grossAmount:100,
    feeAmount:5,netAmount:95,matchedTenderAmount:100,variance:0,
    transactionIds:["sale-ledger-1"],status:"review_pending",actorUid:"manager"
  }));
  const note=doc(db,`stores/${store}/finance/salesLedger/discrepancies/note-1`);
  await assertSucceeds(setDoc(note,{
    transactionId:"sale-ledger-1",note:"Investigating payout difference",
    status:"open",actorUid:"manager"
  }));
  await assertFails(updateDoc(payout,{status:"settled"}));
  await assertFails(updateDoc(note,{status:"closed"}));
});
