import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { collection, doc, getDoc, getDocs, setDoc } from "firebase/firestore";
import { approveStocktakeTransaction } from "../src/services/inventoryStocktakeTransactions.js";
import { postInventoryAdjustmentTransaction, transferInventoryTransaction } from "../src/services/inventoryOperations.js";
import { postWasteTransaction } from "../src/services/wasteTransactions.js";
import { publishRecipeVersion } from "../src/services/recipeTransactions.js";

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
  assert.equal((await getDocs(collection(f.db, `${base}/auditLogs`))).docs.some(row => row.data().action === "stocktake_approved" && row.data().entityId === f.id), false);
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


async function inventoryFixture({ stockOnHand = 10, countToBase = 1, zoneBalances, zone = "Freezer" } = {}) {
  const id = `inventory-operation-${++sequence}`;
  await env.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), `${base}/inventory/${id}`), {
      name: "Test inventory item", stockOnHand, countToBase, countUnit: "case",
      baseUnit: "piece", unit: "piece", zone, ...(zoneBalances ? { zoneBalances } : {})
    });
  });
  return { id, db: env.authenticatedContext("stocktake-manager").firestore() };
}

test("manager stock adjustment atomically updates balance, movement and audit", async () => {
  const f = await inventoryFixture({ stockOnHand: 10 });
  const result = await postInventoryAdjustmentTransaction({
    db: f.db, store, itemId: f.id, quantity: -3, reason: "Damaged during handling",
    actorUid: "stocktake-manager"
  });
  assert.equal(result.after, 7);
  assert.equal((await getDoc(doc(f.db, `${base}/inventory/${f.id}`))).data().stockOnHand, 7);
  const movements = await getDocs(collection(f.db, `${base}/inventory/${f.id}/movements`));
  const audit = await getDocs(collection(f.db, `${base}/auditLogs`));
  assert.equal(movements.size, 1);
  assert.equal(movements.docs[0].data().quantityChange, -3);
  assert.ok(audit.docs.some(row => row.data().action === "stock_adjustment_posted" && row.data().entityId === f.id));
});

test("stock adjustment rejects a negative resulting balance without partial writes", async () => {
  const f = await inventoryFixture({ stockOnHand: 2 });
  await assert.rejects(() => postInventoryAdjustmentTransaction({
    db: f.db, store, itemId: f.id, quantity: -3, reason: "Correction",
    actorUid: "stocktake-manager"
  }), /negative stock balance/);
  assert.equal((await getDoc(doc(f.db, `${base}/inventory/${f.id}`))).data().stockOnHand, 2);
  assert.equal((await getDocs(collection(f.db, `${base}/inventory/${f.id}/movements`))).size, 0);
  assert.equal((await getDocs(collection(f.db, `${base}/auditLogs`))).docs.some(row => row.data().action === "stocktake_approved" && row.data().entityId === f.id), false);
});

test("inter-zone transfer atomically posts paired movements, transfer and audit", async () => {
  const f = await inventoryFixture({
    countToBase: 12,
    zoneBalances: { Freezer: 36, Chiller: 12 }
  });
  const result = await transferInventoryTransaction({
    db: f.db, store, itemId: f.id, quantity: 2, from: "Freezer", to: "Chiller",
    reason: "Move stock for service", actorUid: "stocktake-manager"
  });
  assert.equal(result.quantity, 24);
  assert.equal(result.sourceAfter, 12);
  assert.equal(result.destinationAfter, 36);
  const item = (await getDoc(doc(f.db, `${base}/inventory/${f.id}`))).data();
  assert.deepEqual(item.zoneBalances, { Freezer: 12, Chiller: 36 });
  const movements = await getDocs(collection(f.db, `${base}/inventory/${f.id}/movements`));
  const transfers = await getDocs(collection(f.db, `${base}/stockTransfers`));
  const audit = await getDocs(collection(f.db, `${base}/auditLogs`));
  assert.equal(movements.size, 2);
  assert.deepEqual(movements.docs.map(row => row.data().type).sort(), ["transfer_in", "transfer_out"]);
  assert.equal(transfers.size, 1);
  assert.ok(audit.docs.some(row => row.data().action === "stock_transfer_posted" && row.data().entityId === result.transferId));
});

test("inter-zone transfer rejects insufficient source stock without partial writes", async () => {
  const f = await inventoryFixture({
    countToBase: 12,
    zoneBalances: { Freezer: 12, Chiller: 0 }
  });
  await assert.rejects(() => transferInventoryTransaction({
    db: f.db, store, itemId: f.id, quantity: 2, from: "Freezer", to: "Chiller",
    reason: "Move stock", actorUid: "stocktake-manager"
  }), /Insufficient stock in the source zone/);
  const item = (await getDoc(doc(f.db, `${base}/inventory/${f.id}`))).data();
  assert.deepEqual(item.zoneBalances, { Freezer: 12, Chiller: 0 });
  assert.equal((await getDocs(collection(f.db, `${base}/inventory/${f.id}/movements`))).size, 0);
  assert.equal((await getDocs(collection(f.db, `${base}/stockTransfers`))).docs.some(row => row.data().itemId === f.id), false);
  assert.equal((await getDocs(collection(f.db, `${base}/auditLogs`))).docs.some(row => row.data().action === "stock_transfer_posted" && row.data().newValue?.itemId === f.id), false);
});


test("waste posting atomically deducts stock, snapshots weighted cost and appends audit", async () => {
  const f = await inventoryFixture({ stockOnHand: 10 });
  await env.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), `${base}/inventory/${f.id}`), {
      averageCost: 2.5
    }, { merge: true });
  });
  const result = await postWasteTransaction({
    db: f.db, store, actorUid: "stocktake-manager",
    targets: [{ itemId: f.id, itemName: "Test inventory item", amount: 2, unit: "piece" }],
    mode: "raw", itemId: f.id, itemName: "Test inventory item", quantity: 2,
    unit: "piece", reasonCode: "expired_shelf_life", reasonLabel: "Expired / past shelf-life",
    financialBucket: "Expired / FEFO", expenseAccount: "cogs_waste"
  });
  assert.equal(result.calculatedPesoCost, 5);
  assert.equal((await getDoc(doc(f.db, `${base}/inventory/${f.id}`))).data().stockOnHand, 8);
  const movements = await getDocs(collection(f.db, `${base}/inventory/${f.id}/movements`));
  assert.equal(movements.size, 1);
  assert.equal(movements.docs[0].data().type, "waste");
  const waste = (await getDoc(doc(f.db, `${base}/inventory/waste/records/${result.wasteId}`))).data();
  assert.equal(waste.status, "posted");
  assert.equal(waste.calculatedPesoCost, 5);
  assert.equal(waste.costLines[0].unitCost, 2.5);
  const audit = await getDocs(collection(f.db, `${base}/auditLogs`));
  assert.ok(audit.docs.some(row => row.data().action === "inventory_waste_posted" && row.data().entityId === result.wasteId));
});

test("waste posting rejects insufficient stock without partial records", async () => {
  const f = await inventoryFixture({ stockOnHand: 1 });
  await env.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), `${base}/inventory/${f.id}`), {
      costPrice: 3
    }, { merge: true });
  });
  await assert.rejects(() => postWasteTransaction({
    db: f.db, store, actorUid: "stocktake-manager",
    targets: [{ itemId: f.id, itemName: "Test inventory item", amount: 2, unit: "piece" }],
    mode: "raw", itemId: f.id, itemName: "Test inventory item", quantity: 2,
    unit: "piece", reasonCode: "prep_loss", reasonLabel: "Preparation loss"
  }), /Insufficient stock/);
  assert.equal((await getDoc(doc(f.db, `${base}/inventory/${f.id}`))).data().stockOnHand, 1);
  assert.equal((await getDocs(collection(f.db, `${base}/inventory/${f.id}/movements`))).size, 0);
  assert.equal((await getDocs(collection(f.db, `${base}/inventory/waste/records`))).docs.some(row => row.data().costLines?.some(line => line.itemId === f.id)), false);
  assert.equal((await getDocs(collection(f.db, `${base}/auditLogs`))).docs.some(row => row.data().action === "inventory_waste_posted" && row.data().newValue?.itemId === f.id), false);
});


test("recipe publishing validates live ingredients and atomically versions BOM with audit", async () => {
  const menuId = `menu-recipe-${++sequence}`;
  const ingredientId = `recipe-ingredient-${sequence}`;
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await setDoc(doc(db, `${base}/inventory/${menuId}`), {
      name: "Test menu item", isMenuItem: true, active: true, recipeVersionNumber: 0
    });
    await setDoc(doc(db, `${base}/inventory/${ingredientId}`), {
      name: "Test bun", recordType: "raw_material", active: true,
      unit: "piece", costPrice: 4
    });
  });
  const db = env.authenticatedContext("stocktake-manager").firestore();
  const result = await publishRecipeVersion({
    db, store, itemId: menuId, actorUid: "stocktake-manager",
    stockMode: "made_to_order", yieldUnit: "portion",
    lines: [{ ingredientId, quantity: 1, role: "Core" }]
  });
  assert.equal(result.versionNumber, 1);
  assert.equal(result.recipe[0].unitCost, 4);
  const menu = (await getDoc(doc(db, `${base}/inventory/${menuId}`))).data();
  assert.equal(menu.recipeVersionId, result.versionId);
  assert.equal(menu.recipeVersionNumber, 1);
  const version = (await getDoc(doc(db, `${base}/recipeVersions/${result.versionId}`))).data();
  assert.equal(version.recipe[0].ingredientId, ingredientId);
  const audit = await getDocs(collection(db, `${base}/auditLogs`));
  assert.ok(audit.docs.some(row => row.data().action === "recipe_version_published" && row.data().entityId === menuId));
});

test("recipe publishing rejects duplicate, missing and inactive ingredients", async () => {
  const menuId = `menu-invalid-${++sequence}`;
  const inactiveId = `inactive-ingredient-${sequence}`;
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await setDoc(doc(db, `${base}/inventory/${menuId}`), {
      name: "Test menu item", isMenuItem: true, recipeVersionNumber: 0
    });
    await setDoc(doc(db, `${base}/inventory/${inactiveId}`), {
      name: "Inactive ingredient", recordType: "raw_material", active: false
    });
  });
  const db = env.authenticatedContext("stocktake-manager").firestore();
  await assert.rejects(() => publishRecipeVersion({
    db, store, itemId: menuId, actorUid: "stocktake-manager",
    lines: [{ ingredientId: inactiveId, quantity: 1 }, { ingredientId: inactiveId, quantity: 2 }]
  }), /Duplicate recipe components/);
  await assert.rejects(() => publishRecipeVersion({
    db, store, itemId: menuId, actorUid: "stocktake-manager",
    lines: [{ ingredientId: "missing-ingredient", quantity: 1 }]
  }), /no longer exists/);
  await assert.rejects(() => publishRecipeVersion({
    db, store, itemId: menuId, actorUid: "stocktake-manager",
    lines: [{ ingredientId: inactiveId, quantity: 1 }]
  }), /missing or inactive/);
  assert.equal((await getDoc(doc(db, `${base}/inventory/${menuId}`))).data().recipeVersionNumber, 0);
  assert.equal((await getDocs(collection(db, `${base}/recipeVersions`))).docs.some(row => row.data().itemId === menuId), false);
});
