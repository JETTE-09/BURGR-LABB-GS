import {before,after,test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {initializeTestEnvironment,assertSucceeds,assertFails} from "@firebase/rules-unit-testing";
import {doc,setDoc,getDoc,updateDoc} from "firebase/firestore";
import {recordSupplierPaymentBatch} from "../src/services/purchasingTransactions.js";

const projectId="burgr-labb-gs",store="burgr-labb",base=\`stores/\${store}\`;
let env;
const perms=Object.fromEntries(["purchasing","finance","admin"].map(k=>[k,{read:true,write:true,manage:true,auditRead:true}]));
before(async()=>{
 env=await initializeTestEnvironment({projectId,firestore:{host:"127.0.0.1",port:8080,rules:fs.readFileSync("firestore.rules","utf8")}});
 await env.withSecurityRulesDisabled(async ctx=>{
  const db=ctx.firestore();
  await setDoc(doc(db,\`\${base}/members/manager\`),{active:true,role:"manager",permissions:perms});
  await setDoc(doc(db,\`\${base}/members/cashier\`),{active:true,role:"cashier",permissions:perms});
 });
});
after(async()=>{await env?.cleanup();});

test("non-manager can submit a bill for approval but cannot create an approved payable",async()=>{
 const db=env.authenticatedContext("cashier").firestore();
 await assertSucceeds(setDoc(doc(db,\`\${base}/purchasing/bills/records/pending\`),{createdBy:"cashier",supplierId:"supplier-1",amount:1200,status:"pending_approval",approvalStatus:"pending"}));
 await assertFails(setDoc(doc(db,\`\${base}/purchasing/bills/records/unauthorized\`),{createdBy:"cashier",supplierId:"supplier-1",amount:1200,status:"unpaid",approvalStatus:"approved"}));
});

test("manager can approve a pending bill without changing its invoice amount",async()=>{
 const db=env.authenticatedContext("manager").firestore(),ref=doc(db,\`\${base}/purchasing/bills/records/approve-me\`);
 await env.withSecurityRulesDisabled(async ctx=>setDoc(doc(ctx.firestore(),\`\${base}/purchasing/bills/records/approve-me\`),{createdBy:"cashier",supplierId:"supplier-1",amount:1200,paidAmount:0,balance:1200,status:"pending_approval",approvalStatus:"pending"}));
 await assertSucceeds(updateDoc(ref,{status:"unpaid",approvalStatus:"approved",approvedBy:"manager",approvedAt:new Date(),updatedAt:new Date(),updatedBy:"manager"}).catch(()=>Promise.reject(new Error("Approval must use server timestamps in the client."))));
});

test("batch payment atomically reduces safe, posts allocations and retains bill facts",async()=>{
 const db=env.authenticatedContext("manager").firestore();
 await env.withSecurityRulesDisabled(async ctx=>{
  const admin=ctx.firestore();
  await setDoc(doc(admin,\`\${base}/finance/safeBalance\`),{balance:5000,updatedBy:"manager"});
  await setDoc(doc(admin,\`\${base}/purchasing/bills/records/batch-a\`),{supplierId:"supplier-a",supplierName:"Supplier A",amount:1800,paidAmount:0,balance:1800,status:"unpaid",createdBy:"manager"});
  await setDoc(doc(admin,\`\${base}/purchasing/bills/records/batch-b\`),{supplierId:"supplier-b",supplierName:"Supplier B",amount:700,paidAmount:0,balance:700,status:"unpaid",createdBy:"manager"});
 });
 const result=await recordSupplierPaymentBatch({db,store,payments:[{billId:"batch-a",amount:1800,paymentId:"pay-a"},{billId:"batch-b",amount:700,paymentId:"pay-b"}],runId:"run-good",paymentDate:"2026-12-25",actorUid:"manager"});
 assert.equal(result.total,2500);assert.equal(result.count,2);
 const [safe,a,b,p,run]=await Promise.all([
  getDoc(doc(db,\`\${base}/finance/safeBalance\`)),getDoc(doc(db,\`\${base}/purchasing/bills/records/batch-a\`)),getDoc(doc(db,\`\${base}/purchasing/bills/records/batch-b\`)),getDoc(doc(db,\`\${base}/purchasing/payments/records/pay-a\`)),getDoc(doc(db,\`\${base}/purchasing/paymentRuns/records/run-good\`))
 ]);
 assert.equal(safe.data().balance,2500);assert.equal(a.data().amount,1800);assert.equal(a.data().status,"paid");assert.equal(b.data().status,"paid");assert.equal(p.data().paymentRunId,"run-good");assert.equal(run.data().status,"posted");
});

test("insufficient safe balance rejects the complete batch without changing bills",async()=>{
 const db=env.authenticatedContext("manager").firestore();
 await env.withSecurityRulesDisabled(async ctx=>{
  const admin=ctx.firestore();
  await setDoc(doc(admin,\`\${base}/finance/safeBalance\`),{balance:100,updatedBy:"manager"});
  await setDoc(doc(admin,\`\${base}/purchasing/bills/records/too-large\`),{supplierId:"supplier",amount:500,paidAmount:0,balance:500,status:"unpaid"});
 });
 await assert.rejects(()=>recordSupplierPaymentBatch({db,store,payments:[{billId:"too-large",amount:500,paymentId:"too-large-payment"}],runId:"run-insufficient",actorUid:"manager"}),/Insufficient back-office safe balance/);
 const bill=(await getDoc(doc(db,\`\${base}/purchasing/bills/records/too-large\`))).data();
 assert.equal(bill.balance,500);assert.equal(bill.paidAmount,0);
});
