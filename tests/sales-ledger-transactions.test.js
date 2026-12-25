import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { initializeTestEnvironment, assertFails, assertSucceeds } from "@firebase/rules-unit-testing";
import { collection, doc, getDoc, getDocs, setDoc, updateDoc } from "firebase/firestore";
import { postSaleToLedger, postSaleRefundTransaction, appendLedgerCorrection } from "../src/services/salesLedgerTransactions.js";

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
  const sale=(await getDoc(doc(db,`stores/${store}/sales/sale-ledger-1`))).data();
  assert.equal(sale.paymentStatus,"paid");
  assert.equal(sale.refundStatus,"none");
  assert.equal(sale.amountRefunded,0);
  assert.equal(sale.netPaid,100);
  assert.equal(sale.amountPaid,100);
  assert.equal(sale.amountTendered,100);
  assert.equal(sale.balanceDue,0);
  assert.equal(sale.ledgerRecordId,"sale-ledger-1");
  assert.equal(sale.receiptNumber,"BL-00000001");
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
  }),/Tender is short/);
});

test("appends a linked correction without changing the original transaction",async()=>{
  const id=await appendLedgerCorrection({
    db,store,transactionId:"sale-ledger-1",type:"credit_memo",amount:25,
    reason:"Customer returned one item",actorUid:"manager"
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


test("ledger reconciles VAT-inclusive POS discounts without charging VAT twice", async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), `stores/${store}/sales/sale-vat-inclusive`), {
      orderNumber: "BL-VAT-IN", status: "completed", createdBy: "manager", createdAt: new Date(),
      items: [{
        id: "burger", name: "Burger", price: 112, quantity: 1,
        gross_amount: 112, discount_amount: 16.2, promo_discount: 11.2,
        voucher_discount: 5, net_amount: 95.8, netRevenueAmount: 85.54,
        taxClass: "vatable", tax_amount: 10.26, unitCogs: 20, recipe: []
      }],
      subtotal: 112, gross_amount: 112, discountAmount: 16.2,
      promoDiscount: 11.2, voucherDiscount: 5,
      discountBreakdown: { promotionDiscount: 11.2, voucherDiscount: 5, statutoryDiscount: 0 },
      net_amount: 95.8, netRevenue: 85.54, customerTaxAmount: 0,
      taxBreakdown: {
        taxRegime: "vat_registered", priceTaxInclusive: true, vatRate: 0.12,
        vatableSales: 85.54, outputVat: 10.26, customerTaxAmount: 0
      },
      taxConfigSnapshot: { taxRegime: "vat_registered", vatRate: 0.12, priceTaxInclusive: true },
      total: 95.8, amountDue: 95.8
    });
  });
  await postSaleToLedger({
    db, store, saleId: "sale-vat-inclusive", actorUid: "manager", terminalId: "terminal-1",
    tenders: [{ type: "gcash", amount: 95.8, referenceNumber: "VAT-IN-001" }]
  });
  const ledger = (await getDoc(doc(db, `stores/${store}/finance/salesLedger/records/sale-vat-inclusive`))).data();
  assert.equal(ledger.grossSales, 112);
  assert.equal(ledger.discountAmount, 16.2);
  assert.equal(ledger.voucherDiscount, 5);
  assert.equal(ledger.netCustomerSubtotal, 95.8);
  assert.equal(ledger.netSales, 85.54);
  assert.equal(ledger.outputVat, 10.26);
  assert.equal(ledger.customerTaxAmount, 0);
  assert.equal(ledger.amountDue, 95.8);
});

test("ledger adds VAT-exclusive customer tax to the tender reconciliation", async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), `stores/${store}/sales/sale-vat-exclusive`), {
      orderNumber: "BL-VAT-EX", status: "completed", createdBy: "manager", createdAt: new Date(),
      items: [{
        id: "burger", name: "Burger", price: 100, quantity: 1,
        gross_amount: 100, discount_amount: 0, net_amount: 100,
        netRevenueAmount: 100, taxClass: "vatable", tax_amount: 12, unitCogs: 20, recipe: []
      }],
      subtotal: 100, gross_amount: 100, discountAmount: 0,
      net_amount: 100, netRevenue: 100, customerTaxAmount: 12,
      taxBreakdown: {
        taxRegime: "vat_registered", priceTaxInclusive: false, vatRate: 0.12,
        vatableSales: 100, outputVat: 12, customerTaxAmount: 12
      },
      taxConfigSnapshot: { taxRegime: "vat_registered", vatRate: 0.12, priceTaxInclusive: false },
      total: 112, amountDue: 112
    });
  });
  await postSaleToLedger({
    db, store, saleId: "sale-vat-exclusive", actorUid: "manager", terminalId: "terminal-1",
    tenders: [{ type: "gcash", amount: 112, referenceNumber: "VAT-EX-001" }]
  });
  const ledger = (await getDoc(doc(db, `stores/${store}/finance/salesLedger/records/sale-vat-exclusive`))).data();
  assert.equal(ledger.netSales, 100);
  assert.equal(ledger.outputVat, 12);
  assert.equal(ledger.customerTaxAmount, 12);
  assert.equal(ledger.amountDue, 112);
});


test("cash overpayment records change and synchronizes net cash to the active shift",async()=>{
  await env.withSecurityRulesDisabled(async ctx=>{
    await setDoc(doc(ctx.firestore(),`stores/${store}/finance/cashSessions/records/shift-ledger-2`),{
      status:"open",terminalId:"terminal-1",cashierUid:"manager",cashSales:0,businessDate:"2026-12-25"
    });
  });
  const posted=await postSaleToLedger({
    db,store,saleId:"sale-ledger-2",actorUid:"manager",terminalId:"terminal-1",
    shiftId:"shift-ledger-2",tenders:[{type:"cash",amount:120}]
  });
  assert.equal(posted.amountDue,100);
  assert.equal(posted.amountTendered,120);
  assert.equal(posted.changeGiven,20);
  const ledger=(await getDoc(doc(db,`stores/${store}/finance/salesLedger/records/sale-ledger-2`))).data();
  assert.equal(ledger.tenderTotal,120);
  assert.equal(ledger.netTendered,100);
  assert.equal(ledger.changeGiven,20);
  assert.equal(ledger.cashNet,100);
  const sale=(await getDoc(doc(db,`stores/${store}/sales/sale-ledger-2`))).data();
  assert.equal(sale.paymentStatus,"paid");
  assert.equal(sale.amountPaid,100);
  assert.equal(sale.amountTendered,120);
  assert.equal(sale.changeGiven,20);
  const shift=(await getDoc(doc(db,`stores/${store}/finance/cashSessions/records/shift-ledger-2`))).data();
  assert.equal(shift.cashSales,100);
});

test("partial cash refund and full void append reversals and synchronize Sales and cash drawer",async()=>{
  await env.withSecurityRulesDisabled(async ctx=>{
    const admin=ctx.firestore();
    await setDoc(doc(admin,`stores/${store}/sales/sale-refund-1`),{
      transactionId:"sale-refund-1",status:"completed",total:100,amountDue:100,
      paymentStatus:"paid",refundStatus:"none",amountPaid:100,amountTendered:100,
      balanceDue:0,amountRefunded:0,netPaid:100,ledgerRecordId:"sale-refund-1",
      ledgerDocumentNumber:"BL-00000021",receiptNumber:"BL-00000021",
      paymentMethod:"cash",paymentMethods:["cash"],tenders:[{type:"cash",amount:100}],
      lastRefundId:null,lastRefundAmount:0,lastRefundMethod:null,lastRefundReference:null,
      lastRefundReason:null,lastRefundAt:null,lastRefundBy:null
    });
    await setDoc(doc(admin,`stores/${store}/finance/salesLedger/records/sale-refund-1`),{
      transactionId:"sale-refund-1",sourceSaleId:"sale-refund-1",status:"completed",
      ledgerDocumentNumber:"BL-00000021",amountDue:100,tenderTotal:100,netTendered:100,
      grossSales:100,netSales:90,outputVat:10,customerTaxAmount:0,discountAmount:0,
      totalCogs:40,grossProfit:50,deliveryFee:0,serviceCharge:0,tips:0,
      paymentMethod:"cash",paymentMethods:["cash"],tenders:[{type:"cash",amount:100}]
    });
    await setDoc(doc(admin,`stores/${store}/finance/cashSessions/records/shift-refund-1`),{
      status:"open",terminalId:"terminal-1",cashierUid:"manager",cashSales:100,cashRefunds:0
    });
  });
  const partial=await postSaleRefundTransaction({
    db,store,transactionId:"sale-refund-1",type:"refund",amount:25,
    reason:"Partial order quality refund",actorUid:"manager",refundMethod:"cash",
    shiftId:"shift-refund-1",terminalId:"terminal-1"
  });
  assert.equal(partial.refundStatus,"partially_refunded");
  assert.equal(partial.amountRefunded,25);
  assert.equal(partial.netPaid,75);
  const partialSale=(await getDoc(doc(db,`stores/${store}/sales/sale-refund-1`))).data();
  assert.equal(partialSale.paymentStatus,"partially_refunded");
  assert.equal(partialSale.amountRefunded,25);
  assert.equal(partialSale.netPaid,75);
  const partialAdjustment=(await getDoc(doc(db,`stores/${store}/finance/salesLedger/adjustments/${partial.adjustmentId}`))).data();
  assert.equal(partialAdjustment.type,"refund");
  assert.equal(partialAdjustment.amount,25);
  assert.equal(partialAdjustment.netSalesReversal,22.5);
  assert.equal(partialAdjustment.outputVatReversal,2.5);
  assert.equal(partialAdjustment.cashRefund,25);
  const shiftAfterCash=(await getDoc(doc(db,`stores/${store}/finance/cashSessions/records/shift-refund-1`))).data();
  assert.equal(shiftAfterCash.cashRefunds,25);
  const movements=await getDocs(collection(db,`stores/${store}/finance/cashMovements/records`));
  assert.ok(movements.docs.some(d=>d.data().correctionId===partial.adjustmentId&&d.data().type==="cash_refund"));

  const voided=await postSaleRefundTransaction({
    db,store,transactionId:"sale-refund-1",type:"void",amount:75,
    reason:"Full sale void after partial refund",actorUid:"manager",refundMethod:"gcash",
    referenceNumber:"GCASH-VOID-1"
  });
  assert.equal(voided.refundStatus,"voided");
  assert.equal(voided.amountRefunded,100);
  assert.equal(voided.netPaid,0);
  const voidSale=(await getDoc(doc(db,`stores/${store}/sales/sale-refund-1`))).data();
  assert.equal(voidSale.paymentStatus,"voided");
  assert.equal(voidSale.amountRefunded,100);
  assert.equal(voidSale.netPaid,0);
  const shiftAfterNonCash=(await getDoc(doc(db,`stores/${store}/finance/cashSessions/records/shift-refund-1`))).data();
  assert.equal(shiftAfterNonCash.cashRefunds,25);
  await assert.rejects(()=>postSaleRefundTransaction({
    db,store,transactionId:"sale-refund-1",type:"refund",amount:1,
    reason:"Duplicate refund",actorUid:"manager",refundMethod:"gcash",referenceNumber:"DUP-1"
  }),/fully refunded or voided/);
});
