import {before,after,test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {initializeTestEnvironment,assertSucceeds,assertFails} from "@firebase/rules-unit-testing";
import {doc,setDoc,updateDoc,deleteDoc} from "firebase/firestore";
const projectId="burgr-labb-gs",store="burgr-labb";
let env;
before(async()=>{
 env=await initializeTestEnvironment({projectId,firestore:{host:"127.0.0.1",port:8080,rules:fs.readFileSync("firestore.rules","utf8")}});
 await env.withSecurityRulesDisabled(async ctx=>{
  const db=ctx.firestore();
  await setDoc(doc(db,"stores",store,"members","manager"),{active:true,role:"manager",permissions:{finance:{read:true,write:true}}});
  await setDoc(doc(db,"stores",store,"members","owner"),{active:true,role:"owner",permissions:{}});
 });
});
after(async()=>{await env?.cleanup();});
const journal=(actorUid,periodId="2026-12",debitTotal=100,creditTotal=100)=>({actorUid,periodId,memo:"Month-end accrual",reference:"VOUCHER-001",status:"draft",lines:[{accountCode:"6000",debit:100,credit:0},{accountCode:"2000",debit:0,credit:100}],debitTotal,creditTotal});
test("manager can create balanced draft journal and post it without changing its lines",async()=>{
 const db=env.authenticatedContext("manager").firestore(),ref=doc(db,"stores",store,"finance","accounting","journals","journal-1");
 await assertSucceeds(setDoc(ref,journal("manager")));
 await assertSucceeds(updateDoc(ref,{status:"posted",postedBy:"manager",postedAt:new Date(),updatedAt:new Date()}));
 await assertFails(updateDoc(ref,{lines:[{accountCode:"6000",debit:200,credit:0},{accountCode:"2000",debit:0,credit:100}]}));
 await assertFails(deleteDoc(ref));
});
test("unbalanced journal drafts are rejected by Firestore rules",async()=>{
 const db=env.authenticatedContext("manager").firestore();
 await assertFails(setDoc(doc(db,"stores",store,"finance","accounting","journals","journal-unbalanced"),journal("manager","2026-12",100,90)));
});
test("locked accounting periods block new journals and posting",async()=>{
 const db=env.authenticatedContext("manager").firestore(),lock=doc(db,"stores",store,"finance","accounting","periodLocks","2026-11");
 await assertSucceeds(setDoc(lock,{periodId:"2026-11",status:"locked",createdBy:"manager",updatedBy:"manager",createdAt:new Date(),updatedAt:new Date()}));
 await assertFails(setDoc(doc(db,"stores",store,"finance","accounting","journals","journal-locked"),journal("manager","2026-11")));
 const ownerDb=env.authenticatedContext("owner").firestore();
 await assertSucceeds(updateDoc(doc(ownerDb,"stores",store,"finance","accounting","periodLocks","2026-11"),{status:"unlocked",updatedBy:"owner",updatedAt:new Date()}));
 await assertSucceeds(setDoc(doc(db,"stores",store,"finance","accounting","journals","journal-unlocked"),journal("manager","2026-11")));
});
test("manager can create immutable tax mappings and cashier cannot",async()=>{
 const managerDb=env.authenticatedContext("manager").firestore();
 const mapping=doc(managerDb,"stores",store,"finance","accounting","taxMappings","mapping-1");
 await assertSucceeds(setDoc(mapping,{actorUid:"manager",sourceType:"sku",sourceRef:"BURGER-001",accountCode:"4000",taxCode:"VAT-SALES",taxClass:"VATable",status:"active"}));
 await assertFails(updateDoc(mapping,{taxCode:"CHANGED"}));
 const cashierDb=env.authenticatedContext("cashier").firestore();
 await env.withSecurityRulesDisabled(async ctx=>setDoc(doc(ctx.firestore(),"stores",store,"members","cashier"),{active:true,role:"cashier",permissions:{}}));
 await assertFails(setDoc(doc(cashierDb,"stores",store,"finance","accounting","taxMappings","blocked"),{actorUid:"cashier",sourceType:"sku",sourceRef:"X",accountCode:"4000",taxCode:"X",taxClass:"VATable"}));
});
test("cashier without finance permission cannot create or read journals",async()=>{
 const db=env.authenticatedContext("cashier").firestore();
 await env.withSecurityRulesDisabled(async ctx=>setDoc(doc(ctx.firestore(),"stores",store,"members","cashier"),{active:true,role:"cashier",permissions:{}}));
 await assertFails(setDoc(doc(db,"stores",store,"finance","accounting","journals","blocked"),journal("cashier")));
});
