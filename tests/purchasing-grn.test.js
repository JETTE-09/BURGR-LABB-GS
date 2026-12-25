import {before,after,test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {initializeTestEnvironment} from "@firebase/rules-unit-testing";
import {doc,setDoc,getDoc,collection,getDocs} from "firebase/firestore";
import {postGoodsReceipt,recordSupplierPayment,createPurchaseOrderTransaction,transitionPurchaseOrderTransaction,closePurchaseOrderBalanceTransaction} from "../src/services/purchasingTransactions.js";
import {createReorderDraftTransaction} from "../src/services/reorderTransactions.js";

const projectId="burgr-labb-gs",store="burgr-labb";let env,seq=0;
before(async()=>{env=await initializeTestEnvironment({projectId,firestore:{host:"127.0.0.1",port:8080,rules:fs.readFileSync("firestore.rules","utf8")}});
 await env.withSecurityRulesDisabled(async ctx=>{await setDoc(doc(ctx.firestore(),`stores/${store}/members/receiver`),{active:true,role:"manager",permissions:Object.fromEntries(["inventory","purchasing","admin"].map(k=>[k,{read:true,write:true,manage:true,auditRead:true}]))});});});
after(async()=>{await env?.cleanup();});

async function fixture(){const id="grn-"+(++seq),db=env.authenticatedContext("receiver").firestore(),base=`stores/${store}`;
 await env.withSecurityRulesDisabled(async ctx=>{const a=ctx.firestore();await setDoc(doc(a,`${base}/inventory/bun`),{name:"Buns",recordType:"raw_material",unit:"pc",baseUnit:"pc",stockOnHand:10,costPrice:2});await setDoc(doc(a,`${base}/purchasing/orders/records/${id}`),{supplierId:"bakery",supplierName:"Bakery",status:"sent",total:48,lines:[{productId:"bun",productName:"Buns",orderedQty:4,receivedQty:0,rejectedQty:0,unitCost:12,purchaseToBase:2}]});});
 return {id,db,base};
}

test("GRN posts accepted stock, WAC, immutable movement and rejected-goods credit atomically",async()=>{
 const f=await fixture(),receiptId=f.id+"-receipt";
 const result=await postGoodsReceipt({db:f.db,store,orderId:f.id,receiptId,actorUid:"receiver",supplier:{id:"bakery",name:"Bakery"},lines:[{productId:"bun",productName:"Buns",receivedQty:3,rejectedQty:1,rejectionReason:"Damaged",unitCost:12,purchaseToBase:2}]});
 assert.equal(result.duplicate,false);assert.equal(result.status,"partially_received");
 const item=(await getDoc(doc(f.db,`${f.base}/inventory/bun`))).data();
 assert.equal(item.stockOnHand,14);assert.equal(item.costPrice,3.1429);
 const movements=await getDocs(collection(f.db,`${f.base}/inventory/bun/movements`));assert.equal(movements.size,1);assert.equal(movements.docs[0].data().quantityChange,4);
 const credit=await getDoc(doc(f.db,`${f.base}/purchasing/credits/records/${receiptId}_bun`));assert.equal(credit.data().status,"pending");assert.equal(credit.data().requestedCredit,12);
 const order=(await getDoc(doc(f.db,`${f.base}/purchasing/orders/records/${f.id}`))).data();assert.equal(order.lines[0].receivedQty,2);assert.equal(order.lines[0].rejectedQty,1);
 const commitment=(await getDoc(doc(f.db,`${f.base}/purchasing/supplierCommitments/records/bakery`))).data();assert.equal(commitment.version,1);
 const audit=await getDocs(collection(f.db, `${f.base}/auditLogs`));
 const grnEvent=audit.docs.map(item=>item.data()).find(item=>item.action==="grn_confirmed");
 assert.equal(grnEvent.actorUid,"receiver");
 assert.equal(grnEvent.sourceModule,"purchasing");
 assert.equal(grnEvent.schemaVersion,1);
 assert.equal(grnEvent.entityId,receiptId);
 const duplicate=await postGoodsReceipt({db:f.db,store,orderId:f.id,receiptId,actorUid:"receiver",lines:[{productId:"bun",receivedQty:3,rejectedQty:1,unitCost:12,purchaseToBase:2}]});assert.equal(duplicate.duplicate,true);
});

test("GRN weighted-average costing uses saved weighted-average fallback when costPrice is absent",async()=>{
 const f=await fixture();
 await env.withSecurityRulesDisabled(async ctx=>{
  const ref=doc(ctx.firestore(),`${f.base}/inventory/bun`);
  await setDoc(ref,{name:"Buns",recordType:"raw_material",unit:"pc",baseUnit:"pc",stockOnHand:10,weightedAverageCost:2});
 });
 await postGoodsReceipt({db:f.db,store,orderId:f.id,receiptId:f.id+"-wac-fallback",actorUid:"receiver",lines:[{productId:"bun",productName:"Buns",receivedQty:2,rejectedQty:0,unitCost:12,purchaseToBase:2}]});
 const item=(await getDoc(doc(f.db,`${f.base}/inventory/bun`))).data();
 assert.equal(item.stockOnHand,14);
 assert.equal(item.costPrice,3.1429);
});

test("GRN refuses quantities above outstanding PO balance",async()=>{
 const f=await fixture();
 await assert.rejects(()=>postGoodsReceipt({db:f.db,store,orderId:f.id,receiptId:f.id+"-bad",actorUid:"receiver",lines:[{productId:"bun",receivedQty:5,unitCost:12,purchaseToBase:2}]}),/exceeds outstanding/);
 const item=(await getDoc(doc(f.db,`${f.base}/inventory/bun`))).data();assert.equal(item.stockOnHand,10);
});


test("GRN rejects duplicate SKU lines before posting stock or receipt records", async () => {
 const f=await fixture();
 await assert.rejects(()=>postGoodsReceipt({
  db:f.db,store,orderId:f.id,receiptId:f.id+"-duplicate",
  actorUid:"receiver",
  lines:[
   {productId:"bun",productName:"Buns",receivedQty:1,rejectedQty:0,unitCost:12,purchaseToBase:2},
   {productId:"bun",productName:"Buns",receivedQty:1,rejectedQty:0,unitCost:12,purchaseToBase:2}
  ]
 }),/duplicate inventory SKUs/);
 assert.equal((await getDoc(doc(f.db,`${f.base}/inventory/bun`))).data().stockOnHand,10);
 assert.equal((await getDoc(doc(f.db,`${f.base}/purchasing/receipts/records/${f.id}-duplicate`))).exists(),false);
});

test("supplier payment rejects missing actor identity before writing", async () => {
 const f=await fixture();
 await assert.rejects(()=>recordSupplierPayment({
   db:f.db,store,billId:"bill-1",amount:10,paymentId:"payment-1",actorUid:""
 }),/signed-in actor/);
});


test("supplier payment writes canonical supplier identity and a versioned audit event", async () => {
 const f=await fixture();
 await env.withSecurityRulesDisabled(async ctx=>{
   await setDoc(doc(ctx.firestore(),`${f.base}/purchasing/bills/records/bill-1`),{
     supplierId:"bakery",supplierName:"Bakery",amount:50,paidAmount:0,balance:50,status:"unpaid"
   });
 });
 const result=await recordSupplierPayment({
   db:f.db,store,billId:"bill-1",amount:10,paymentId:"payment-1",method:"Cash",actorUid:"receiver"
 });
 assert.equal(result.duplicate,false);
 const payment=(await getDoc(doc(f.db,`${f.base}/purchasing/payments/records/payment-1`))).data();
 assert.equal(payment.supplierId,"bakery");
 const events=await getDocs(collection(f.db,`${f.base}/auditLogs`));
 const event=events.docs.map(item=>item.data()).find(item=>item.action==="supplier_bill_payment_recorded");
 assert.equal(event.actorUid,"receiver");
 assert.equal(event.sourceModule,"purchasing");
 assert.equal(event.schemaVersion,1);
 const duplicate=await recordSupplierPayment({db:f.db,store,billId:"bill-1",amount:10,paymentId:"payment-1",method:"Cash",actorUid:"receiver"});
 assert.equal(duplicate.duplicate,true);
 const bill=(await getDoc(doc(f.db,`${f.base}/purchasing/bills/records/bill-1`))).data();
 assert.equal(bill.paidAmount,10);
});


test("reorder draft recomputes live stock and open PO commitments atomically", async () => {
 const f=await fixture();
 const flourId = "flour-" + f.id;
 const openOrderId = "open-flour-" + f.id;
 await env.withSecurityRulesDisabled(async ctx=>{
  const db=ctx.firestore();
  await setDoc(doc(db,`${f.base}/purchasing/suppliers/records/bakery`),{name:"Bakery",status:"active",active:true});
  await setDoc(doc(db,`${f.base}/inventory/${flourId}`),{
   name:"Flour",recordType:"raw_material",active:true,primarySupplierId:"bakery",
   stockOnHand:5,unit:"kg",baseUnit:"kg",purchaseUnit:"bag",purchaseToBase:10,
   parWeekday:30,costPrice:4
  });
  await setDoc(doc(db,`${f.base}/purchasing/orders/records/${openOrderId}`),{
   supplierId:"bakery",status:"sent",lines:[{productId:flourId,orderedQty:1,receivedQty:0,rejectedQty:0,cancelledQty:0,purchaseToBase:10}]
  });
 });
 const result=await createReorderDraftTransaction({
  db:f.db,store,supplierId:"bakery",itemIds:[flourId],actorUid:"receiver"
 });
 assert.equal(result.lines[0].suggestedBaseQty,15);
 assert.equal(result.lines[0].orderedQty,1.5);
 assert.equal(result.total,60);
 const order=(await getDoc(doc(f.db,`${f.base}/purchasing/orders/records/${result.orderId}`))).data();
 assert.equal(order.status,"draft");
 assert.equal(order.source,"auto_reorder");
 assert.equal(order.createdBy,"receiver");
 const audits=await getDocs(collection(f.db,`${f.base}/auditLogs`));
 assert.ok(audits.docs.some(row=>row.data().action==="reorder_draft_created"&&row.data().entityId===result.orderId));
 await assert.rejects(()=>createReorderDraftTransaction({
  db:f.db,store,supplierId:"bakery",itemIds:[flourId],actorUid:"receiver"
 }),/already been covered/);
});

test("reorder draft rejects inactive suppliers and changed supplier mappings without writes", async () => {
 const f=await fixture();
 await env.withSecurityRulesDisabled(async ctx=>{
  const db=ctx.firestore();
  await setDoc(doc(db,`${f.base}/purchasing/suppliers/records/bakery`),{name:"Bakery",status:"active",active:true});
  await setDoc(doc(db,`${f.base}/purchasing/suppliers/records/inactive`),{name:"Inactive",status:"inactive",active:false});
  await setDoc(doc(db,`${f.base}/inventory/oil`),{
   name:"Oil",recordType:"raw_material",active:true,primarySupplierId:"other-supplier",
   stockOnHand:1,unit:"L",purchaseToBase:1,reorderPoint:5,costPrice:10
  });
 });
 await assert.rejects(()=>createReorderDraftTransaction({
  db:f.db,store,supplierId:"inactive",itemIds:["oil"],actorUid:"receiver"
 }),/inactive/);
 await assert.rejects(()=>createReorderDraftTransaction({
  db:f.db,store,supplierId:"bakery",itemIds:["oil"],actorUid:"receiver"
 }),/Supplier mapping changed/);
 const orders=await getDocs(collection(f.db,`${f.base}/purchasing/orders/records`));
 assert.equal(orders.docs.some(row=>row.data().source==="auto_reorder"&&(row.data().lines||[]).some(line=>line.productId==="oil")),false);
});


test("reorder draft uses weighted-average cost fallback and rejects missing saved costs", async () => {
 const f=await fixture();
 const flourId = "flour-cost-" + f.id;
 await env.withSecurityRulesDisabled(async ctx=>{
  const db=ctx.firestore();
  await setDoc(doc(db,`${f.base}/purchasing/suppliers/records/bakery`),{name:"Bakery",status:"active",active:true});
  await setDoc(doc(db,`${f.base}/inventory/${flourId}`),{
   name:"Flour",recordType:"raw_material",active:true,primarySupplierId:"bakery",
   stockOnHand:5,unit:"kg",baseUnit:"kg",purchaseUnit:"bag",purchaseToBase:10,
   parWeekday:30,weightedAverageCost:4
  });
 });
 const result=await createReorderDraftTransaction({db:f.db,store,supplierId:"bakery",itemIds:[flourId],actorUid:"receiver"});
 assert.equal(result.total,100);
 assert.equal(result.lines[0].unitCost,40);
 await env.withSecurityRulesDisabled(async ctx=>{
  await setDoc(doc(ctx.firestore(),`${f.base}/inventory/unpriced`),{
   name:"Unpriced item",recordType:"raw_material",active:true,primarySupplierId:"bakery",
   stockOnHand:1,unit:"pc",baseUnit:"pc",purchaseToBase:1,parWeekday:5
  });
 });
 await assert.rejects(()=>createReorderDraftTransaction({
  db:f.db,store,supplierId:"bakery",itemIds:["unpriced"],actorUid:"receiver"
 }),/saved unit cost is missing/);
});

test("purchase order creation, issue and close advance supplier commitments atomically", async () => {
 const f=await fixture();
 const orderId="coordinated-po-"+f.id;
 const supplierId="bakery-"+f.id;
 await env.withSecurityRulesDisabled(async ctx=>{
  await setDoc(doc(ctx.firestore(),`${f.base}/purchasing/suppliers/records/${supplierId}`),{name:"Bakery",status:"active",active:true});
 });
 await createPurchaseOrderTransaction({
  db:f.db,store,orderId,actorUid:"receiver",
  order:{poNumber:"PO-COORD",supplierId,supplierName:"Bakery",status:"draft",total:120,
   lines:[{productId:"bun",productName:"Buns",orderedQty:4,receivedQty:0,rejectedQty:0,cancelledQty:0,purchaseToBase:1,unitCost:30}]}
 });
 let lock=(await getDoc(doc(f.db,`${f.base}/purchasing/supplierCommitments/records/${supplierId}`))).data();
 assert.equal(lock.version,1);
 await transitionPurchaseOrderTransaction({db:f.db,store,orderId,nextStatus:"sent",actorUid:"receiver"});
 lock=(await getDoc(doc(f.db,`${f.base}/purchasing/supplierCommitments/records/${supplierId}`))).data();
 assert.equal(lock.version,2);
 await closePurchaseOrderBalanceTransaction({db:f.db,store,orderId,actorUid:"receiver"});
 lock=(await getDoc(doc(f.db,`${f.base}/purchasing/supplierCommitments/records/${supplierId}`))).data();
 assert.equal(lock.version,3);
 const order=(await getDoc(doc(f.db,`${f.base}/purchasing/orders/records/${orderId}`))).data();
 assert.equal(order.status,"closed");
 assert.equal(order.lines[0].cancelledQty,4);
 const audits=await getDocs(collection(f.db,`${f.base}/auditLogs`));
 assert.ok(audits.docs.some(row=>row.data().entityId===orderId&&row.data().action==="po_draft_created"));
 assert.ok(audits.docs.some(row=>row.data().entityId===orderId&&row.data().action==="po_sent"));
 assert.ok(audits.docs.some(row=>row.data().entityId===orderId&&row.data().action==="po_balance_cancelled"));
});

test("Firestore rules reject purchase-order writes that omit supplier commitment coordination", async () => {
 const f=await fixture();
 await assert.rejects(()=>setDoc(doc(f.db,`${f.base}/purchasing/orders/records/uncoordinated-po`),{
  supplierId:"bakery",supplierName:"Bakery",status:"draft",createdBy:"receiver",lines:[],total:0
 }));
});


test("concurrent auto-reorder attempts serialize on the supplier commitment revision", async () => {
 const f=await fixture();
 const flourId="concurrent-flour-"+f.id;
 const supplierId="bakery-"+f.id;
 await env.withSecurityRulesDisabled(async ctx=>{
  const db=ctx.firestore();
  await setDoc(doc(db,`${f.base}/purchasing/suppliers/records/${supplierId}`),{name:"Bakery",status:"active",active:true});
  await setDoc(doc(db,`${f.base}/inventory/${flourId}`),{
   name:"Flour",recordType:"raw_material",active:true,primarySupplierId:supplierId,
   stockOnHand:2,unit:"kg",baseUnit:"kg",purchaseUnit:"bag",purchaseToBase:10,
   parWeekday:20,costPrice:3
  });
 });
 const attempt=()=>createReorderDraftTransaction({db:f.db,store,supplierId,itemIds:[flourId],actorUid:"receiver"});
 const results=await Promise.allSettled([attempt(),attempt()]);
 assert.equal(results.filter(result=>result.status==="fulfilled").length,1);
 assert.equal(results.filter(result=>result.status==="rejected").length,1);
 const orders=await getDocs(collection(f.db,`${f.base}/purchasing/orders/records`));
 const matching=orders.docs.filter(row=>row.data().source==="auto_reorder"&&(row.data().lines||[]).some(line=>line.productId===flourId));
 assert.equal(matching.length,1);
 const lock=(await getDoc(doc(f.db,`${f.base}/purchasing/supplierCommitments/records/${supplierId}`))).data();
 assert.equal(lock.version,1);
});
