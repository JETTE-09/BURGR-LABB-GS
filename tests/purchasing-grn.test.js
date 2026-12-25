import {before,after,test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {initializeTestEnvironment} from "@firebase/rules-unit-testing";
import {doc,setDoc,getDoc,collection,getDocs} from "firebase/firestore";
import {postGoodsReceipt,recordSupplierPayment} from "../src/services/purchasingTransactions.js";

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
 assert.equal(item.stockOnHand,14);assert.equal(item.costPrice,3.1429);assert.equal(item.createdBy,"receiver");assert.equal(item.updatedBy,"receiver");assert.ok(item.createdAt);assert.ok(item.updatedAt);
 const movements=await getDocs(collection(f.db,`${f.base}/inventory/bun/movements`));assert.equal(movements.size,1);assert.equal(movements.docs[0].data().quantityChange,4);assert.equal(movements.docs[0].data().createdBy,"receiver");assert.ok(movements.docs[0].data().createdAt);
 const credit=await getDoc(doc(f.db,`${f.base}/purchasing/credits/records/${receiptId}_bun`));assert.equal(credit.data().status,"pending");assert.equal(credit.data().requestedCredit,12);assert.equal(credit.data().createdBy,"receiver");assert.ok(credit.data().updatedAt);
 const order=(await getDoc(doc(f.db,`${f.base}/purchasing/orders/records/${f.id}`))).data();assert.equal(order.lines[0].receivedQty,2);assert.equal(order.lines[0].rejectedQty,1);assert.equal(order.updatedBy,"receiver");assert.equal(order.createdBy,"receiver");assert.ok(order.updatedAt);
 const audit=await getDocs(collection(f.db, `${f.base}/auditLogs`));
 const grnEvent=audit.docs.map(item=>item.data()).find(item=>item.action==="grn_confirmed");
 assert.equal(grnEvent.actorUid,"receiver");assert.equal(grnEvent.createdBy,"receiver");
 assert.equal(grnEvent.sourceModule,"purchasing");
 assert.equal(grnEvent.schemaVersion,1);
 assert.equal(grnEvent.entityId,receiptId);
 const duplicate=await postGoodsReceipt({db:f.db,store,orderId:f.id,receiptId,actorUid:"receiver",lines:[{productId:"bun",receivedQty:3,rejectedQty:1,unitCost:12,purchaseToBase:2}]});assert.equal(duplicate.duplicate,true);
});

test("GRN refuses quantities above outstanding PO balance",async()=>{
 const f=await fixture();
 await assert.rejects(()=>postGoodsReceipt({db:f.db,store,orderId:f.id,receiptId:f.id+"-bad",actorUid:"receiver",lines:[{productId:"bun",receivedQty:5,unitCost:12,purchaseToBase:2}]}),/exceeds outstanding/);
 const item=(await getDoc(doc(f.db,`${f.base}/inventory/bun`))).data();assert.equal(item.stockOnHand,10);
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
 assert.equal(bill.paidAmount,10);assert.equal(bill.createdBy,"receiver");assert.equal(bill.updatedBy,"receiver");assert.ok(bill.createdAt);assert.ok(bill.updatedAt);
});
