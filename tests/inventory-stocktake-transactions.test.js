import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { collection, doc, getDoc, getDocs, setDoc } from "firebase/firestore";
import { approveStocktakeTransaction } from "../src/services/inventoryStocktakeTransactions.js";

const projectId = "burgr-labb-gs";
const store = "burgr-labb";
const base = `stores/${store}`;
let env;
let sequence = 0;
const permissions = Object.fromEntries(
  ["sales", "kitchen", "guests", "inventory", "purchasing", "finance", "workforce", "admin"]
    .map(key => [key, { read: true, write: true, manage: true, auditRead: true }])
);

before(async () => {
  env = await initializeTestEnvironment({
    projectId,
    firestore: {
      host: "127.0.0.1",
      port: 8080,
      rules: fs.readFileSync("firestore.rules", "utf8")
    }
  });
  await env.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), `${base}/members/stocktake-manager`), {
      active: true, role: "manager", permissions
    });
  });
});

after(async () => { await env?.cleanup(); });

async function fixture({ stock = 10, factor = 1, unit = "piece", physicalCount = 8 } = {}) {
  const id = `stocktake-${++sequence}`;
  const itemId = `ingredient-${id}`;
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await setDoc(doc(db, `${base}/inventory/${itemId}`), {
      name: "Test ingredient", recordType: "raw_material", stockOnHand: stock,
      unit, baseUnit: unit, countToBase: factor
    });
    await setDoc(doc(db, `${base}/stocktakes/${id}`), {
      status: "pending",
      blind: true,
      submittedBy: "stocktake-manager",
      rows: [{
        itemId, itemName: "Test ingredient", systemQty: stock,
        physicalCount, countUnit: unit, countToBase: factor, baseUnit: unit,
        unitCost: 2
      }],
      createdAt: new Date(),
      submittedAt: new Date()
    });
  });
  return { id, itemId, db: env.authenticatedContext("stocktake-manager").firestore() };
}

test("stocktake approval posts variance, movement and audit event atomically", async () => {
  const f = await fixture();
  const result = await approveStocktakeTransaction({
    db: f.db, store, stocktakeId: f.id, actorUid: "stocktake-manager"
  });
  assert.deepEqual(result, { status: "approved", skuCount: 1, changedSkuCount: 1 });
  const item = (await getDoc(doc(f.db, `${base}/inventory/${f.itemId}`))).data();
  const count = (await getDoc(doc(f.db, `${base}/stocktakes/${f.id}`))).data();
  const movements = await getDocs(collection(f.db, `${base}/inventory/${f.itemId}/movements`));
  const audit = await getDocs(collection(f.db, `${base}/auditLogs`));
  assert.equal(item.stockOnHand, 8);
  assert.equal(count.status, "approved");
  assert.equal(movements.size, 1);
  assert.equal(movements.docs[0].data().quantityChange, -2);
  assert.ok(audit.docs.some(row => row.data().action === "stocktake_approved" && row.data().entityId === f.id));
});

test("stocktake approval rejects inventory movements posted after count submission", async () => {
  const f = await fixture();
  await env.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), `${base}/inventory/${f.itemId}`), {
      stockOnHand: 9
    }, { merge: true });
  });
  await assert.rejects(() => approveStocktakeTransaction({
    db: f.db, store, stocktakeId: f.id, actorUid: "stocktake-manager"
  }), /Stock changed after this count was submitted/);
  assert.equal((await getDoc(doc(f.db, `${base}/inventory/${f.itemId}`))).data().stockOnHand, 9);
  assert.equal((await getDoc(doc(f.db, `${base}/stocktakes/${f.id}`))).data().status, "pending");
  assert.equal((await getDocs(collection(f.db, `${base}/inventory/${f.itemId}/movements`))).size, 0);
  assert.equal((await getDocs(collection(f.db, `${base}/auditLogs`))).size, 0);
});

test("stocktake approval rejects unit or conversion changes after count submission", async () => {
  const f = await fixture({ factor: 12, unit: "pack" });
  await env.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), `${base}/inventory/${f.itemId}`), {
      countToBase: 10
    }, { merge: true });
  });
  await assert.rejects(() => approveStocktakeTransaction({
    db: f.db, store, stocktakeId: f.id, actorUid: "stocktake-manager"
  }), /unit or conversion changed after this count was submitted/);
  assert.equal((await getDoc(doc(f.db, `${base}/inventory/${f.itemId}`))).data().stockOnHand, 10);
  assert.equal((await getDoc(doc(f.db, `${base}/stocktakes/${f.id}`))).data().status, "pending");
});
