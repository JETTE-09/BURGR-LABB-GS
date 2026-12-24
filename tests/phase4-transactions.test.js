import {before,after,test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {initializeTestEnvironment} from "@firebase/rules-unit-testing";
import {doc,setDoc,getDoc,getDocs,collection} from "firebase/firestore";
import {receivePurchaseOrderLine,recordSupplierPayment} from "../src/services/purchasingTransactions.js";

const projectId="burgr-labb-gs",store="burgr-labb",base=`stores/${store}`;
let env,seq=0;

before(async()=>{
  env=await initializeTestEnvironment({projectId,firestore:{host:"127.0.0.1",port:8080,rules:fs.readFileSync("firestore.rules","utf8")}});
  await env.withSecurityRulesDisabled(async ctx=>{
    await setDoc(doc(ctx.firestore(),`${base}/members/phase4-manager`),{
      active:true,role:"manager",
      permissions:Object.fromEntries(["sales","kitchen","guests","inventory","purchasing","finance","workforce","admin"].map(x=>[x,{read:true,write:true,manage:true,auditRead:true}]))
    });
  });
});
after(async()=>{await env?.cleanup();});
const db=()=>env.authenticatedContext("phase4-manager").firestore();

test("goods receipt is atomic and duplicate receipt ID cannot add stock twice",async()=>{
  const f=db(),id=`p4-order-${++seq}`,rid=`p4-receipt-${seq}`,pid=`p4-product-${seq}`;
  await env.withSecurityRulesDisabled(async ctx=>{
    const a=ctx.firestore();
    await setDoc(doc(a,`${base}/inventory/${pid}`),{name:"Buns",stockOnHand:3});
    await setDoc(doc(a,`${base}/purchasing/orders/records/${id}`),{
      supplierName:"Supplier A",lines:[{productId:pid,productName:"Buns",orderedQty:5,receivedQty:0,unitCost:4}],status:"ordered"
    });
  });
  const args={db:f,store,orderId:id,lineIndex:0,productId:pid,quantity:2,receiptId:rid,actorUid:"phase4-manager"};
  assert.equal((await receivePurchaseOrderLine(args)).duplicate,false);
  assert.equal((await getDoc(doc(f,`${base}/inventory/${pid}`))).data().stockOnHand,5);
  assert.equal((await receivePurchaseOrderLine(args)).duplicate,true);
  assert.equal((await getDoc(doc(f,`${base}/inventory/${pid}`))).data().stockOnHand,5);
  assert.equal((await getDoc(doc(f,`${base}/purchasing/orders/records/${id}`))).data().lines[0].receivedQty,2);
  assert.equal((await getDocs(collection(f,`${base}/purchasing/receipts/records`))).size,1);
  assert.equal((await getDocs(collection(f,`${base}/inventory/${pid}/movements`))).size,1);
  await assert.rejects(()=>receivePurchaseOrderLine({...args,receiptId:"p4-over",quantity:4}),/exceeds/);
});

test("supplier payment is idempotent and cannot exceed the bill balance",async()=>{
  const f=db(),id=`p4-bill-${++seq}`;
  await env.withSecurityRulesDisabled(async ctx=>{
    await setDoc(doc(ctx.firestore(),`${base}/purchasing/bills/records/${id}`),{
      supplierId:"supplier-a",supplierName:"Supplier A",amount:100,paidAmount:0,balance:100,status:"unpaid"
    });
  });
  const args={db:f,store,billId:id,amount:30,paymentId:`p4-payment-${seq}`,paymentDate:"2026-12-24",method:"Cash",reference:"RCPT-1",actorUid:"phase4-manager"};
  assert.equal((await recordSupplierPayment(args)).duplicate,false);
  assert.equal((await recordSupplierPayment(args)).duplicate,true);
  const bill=(await getDoc(doc(f,`${base}/purchasing/bills/records/${id}`))).data();
  assert.equal(bill.paidAmount,30);
  assert.equal(bill.balance,70);
  assert.equal((await getDocs(collection(f,`${base}/purchasing/payments/records`))).size,1);
  await assert.rejects(()=>recordSupplierPayment({...args,paymentId:"p4-overpay",amount:71}),/exceeds/);
});

test("receiving requires inventory write permission as well as purchasing write",async()=>{
  const pid=`p4-denied-product-${++seq}`,id=`p4-denied-order-${seq}`;
  await env.withSecurityRulesDisabled(async ctx=>{
    const a=ctx.firestore();
    await setDoc(doc(a,`${base}/members/phase4-no-inventory`),{
      active:true,role:"manager",permissions:{purchasing:{read:true,write:true},inventory:{read:true,write:false}}
    });
    await setDoc(doc(a,`${base}/inventory/${pid}`),{name:"Test",stockOnHand:1});
    await setDoc(doc(a,`${base}/purchasing/orders/records/${id}`),{
      supplier:"Supplier",lines:[{productId:pid,productName:"Test",orderedQty:1,receivedQty:0,unitCost:1}],status:"ordered"
    });
  });
  const restricted=env.authenticatedContext("phase4-no-inventory").firestore();
  await assert.rejects(()=>receivePurchaseOrderLine({
    db:restricted,store,orderId:id,lineIndex:0,productId:pid,quantity:1,
    receiptId:`p4-denied-receipt-${seq}`,actorUid:"phase4-no-inventory"
  }));
});
