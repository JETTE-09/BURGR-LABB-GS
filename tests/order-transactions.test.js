import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc, collection, getDocs, onSnapshot } from "firebase/firestore";
import { updateOrderStatusTransaction, updateKitchenItemStateTransaction, recallKitchenItemsTransaction } from "../src/services/orderTransactions.js";

const projectId = "burgr-labb-gs";
const store = "burgr-labb";
let env;
let sequence = 0;

before(async () => {
  env = await initializeTestEnvironment({
    projectId,
    firestore: {
      host: "127.0.0.1", port: 8080,
      rules: fs.readFileSync("firestore.rules", "utf8")
    }
  });
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), `stores/${store}/members/manager`), {
      active: true, role: "manager",
      permissions: Object.fromEntries(
        ["sales","kitchen","guests","inventory","purchasing","finance","workforce","admin"]
          .map(x => [x, { read: true, write: true, manage: true, auditRead: true }])
      )
    });
  });
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), `stores/${store}/members/cashier`), {
      active: true, role: "cashier",
      permissions: Object.fromEntries(
        ["sales", "kitchen", "inventory", "guests", "admin"]
          .map(x => [x, { read: true, write: true, manage: false, auditRead: true }])
      )
    });
  });
});

after(async () => { await env?.cleanup(); });

async function fixture({ mode = "made_to_order", recipe = [{ ingredientId: "bun", quantity: 1 }],
  stock = 10, menuStock = 10, status = "ready", quantity = 2 } = {}) {
  const id = `tx-test-${++sequence}`;
  const ingredientId = `bun-${id}`;
  recipe = recipe.map(line => ({
    ...line,
    ingredientId: line.ingredientId === "bun" ? ingredientId : line.ingredientId
  }));
  const db = env.authenticatedContext("manager").firestore();
  const base = `stores/${store}`;
  await env.withSecurityRulesDisabled(async ctx => {
    const admin = ctx.firestore();
    await setDoc(doc(admin, `${base}/inventory/burger`), {
      name: "Classic Burger", isMenuItem: true, active: true,
      stockMode: mode, recipe, stockOnHand: menuStock
    });
    await setDoc(doc(admin, `${base}/inventory/${ingredientId}`), {
      name: "Bun", recordType: "raw_material", unit: "piece",
      stockOnHand: stock
    });
    await setDoc(doc(admin, `${base}/sales/${id}`), {
      orderNumber: id, status,
      items: [{
        id: "burger", name: "Classic Burger", quantity,
        stockMode: mode, recipe
      }]
    });
    await setDoc(doc(admin, `${base}/kitchen/${id}`), { status });
  });
  return { db, id, base, ingredientId };
}



async function cashierFixture({ status = "new", quantity = 1 } = {}) {
  const f = await fixture({ status, quantity, stock: 10 });
  const createdAt = new Date("2026-12-25T00:00:00.000Z");
  const metadata = {
    createdAt, createdBy: "cashier", updatedAt: createdAt, updatedBy: "cashier",
    actorUid: "cashier", sourceModule: "pos", schemaVersion: 1, storeId: store
  };
  await env.withSecurityRulesDisabled(async ctx => {
    const admin = ctx.firestore();
    const salesRef = doc(admin, `${f.base}/sales/${f.id}`);
    const kitchenRef = doc(admin, `${f.base}/kitchen/${f.id}`);
    const menuRef = doc(admin, `${f.base}/inventory/burger`);
    const ingredientRef = doc(admin, `${f.base}/inventory/${f.ingredientId}`);
    const items = [{
      id: "burger", productId: "burger", name: "Classic Burger", quantity,
      stockMode: "made_to_order",
      recipe: [{ ingredientId: f.ingredientId, quantity: 1, unit: "piece" }]
    }];
    await setDoc(salesRef, {
      orderNumber: f.id, status, items, total: 50 * quantity, ...metadata
    }, { merge: true });
    await setDoc(kitchenRef, {
      orderNumber: f.id, salesOrderId: f.id, status, items,
      total: 50 * quantity, ...metadata
    }, { merge: true });
    await setDoc(menuRef, { ...metadata }, { merge: true });
    await setDoc(ingredientRef, { ...metadata }, { merge: true });
  });
  return { ...f, db: env.authenticatedContext("cashier").firestore() };
}

async function complete(f) {
  return updateOrderStatusTransaction({
    db: f.db, store, orderId: f.id, status: "completed", actorUid: "manager"
  });
}

async function read(f, path) {
  return (await getDoc(doc(f.db, `${f.base}/${path}`))).data();
}

test("uses saved recipe snapshot after menu recipe is changed", async () => {
  const f = await fixture({
    recipe: [{ ingredientId: "bun", quantity: 2 }], stock: 10, quantity: 2
  });
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), `${f.base}/inventory/burger`), {
      name: "Classic Burger", isMenuItem: true, active: true,
      stockMode: "made_to_order",
      recipe: [{ ingredientId: "bun", quantity: 9 }]
    });
  });
  await complete(f);
  assert.equal((await read(f, `inventory/${f.ingredientId}`)).stockOnHand, 6);
});

test("deducts recipe ingredients and records a movement", async () => {
  const f = await fixture({ stock: 10, quantity: 2 });
  await complete(f);
  assert.equal((await read(f, `inventory/${f.ingredientId}`)).stockOnHand, 8);
  const sale = await read(f, `sales/${f.id}`);
  const kitchen = await read(f, `kitchen/${f.id}`);
  assert.equal(sale.updatedBy, "manager");
  assert.equal(sale.createdBy, "manager");
  assert.ok(sale.createdAt);
  assert.ok(sale.updatedAt);
  assert.equal(sale.completedBy, "manager");
  assert.equal(kitchen.updatedBy, "manager");
  assert.equal(kitchen.createdBy, "manager");
  assert.ok(kitchen.createdAt);
  assert.ok(kitchen.updatedAt);
  const audit = await getDocs(collection(f.db, `${f.base}/auditLogs`));
  assert.ok(audit.docs.some(item => item.data().action === "order_status_changed" && item.data().entityId === f.id && item.data().actorUid === "manager" && item.data().sourceModule === "sales-kitchen"));
  const movements = await getDocs(collection(f.db, `${f.base}/inventory/${f.ingredientId}/movements`));
  assert.equal(movements.size, 1);
  assert.equal(movements.docs[0].data().quantityChange, -2);
});

test("insufficient stock rejects completion without partial writes", async () => {
  const f = await fixture({ stock: 1, quantity: 2 });
  await assert.rejects(() => complete(f), /Insufficient/);
  assert.equal((await read(f, `inventory/${f.ingredientId}`)).stockOnHand, 1);
  assert.equal((await read(f, `sales/${f.id}`)).status, "ready");
  const movements = await getDocs(collection(f.db, `${f.base}/inventory/${f.ingredientId}/movements`));
  assert.equal(movements.size, 0);
});

test("order status changes require an authenticated actor", async () => {
  const f = await fixture();
  await assert.rejects(() => updateOrderStatusTransaction({ db: f.db, store, orderId: f.id, status: "preparing" }), /signed-in employee/);
  assert.equal((await read(f, `sales/${f.id}`)).status, "ready");
});

test("cancelled orders do not deduct inventory", async () => {
  const f = await fixture({ status: "new", stock: 10 });
  await updateOrderStatusTransaction({
    db: f.db, store, orderId: f.id, status: "cancelled", actorUid: "manager"
  });
  assert.equal((await read(f, `inventory/${f.ingredientId}`)).stockOnHand, 10);
  await assert.rejects(() => complete(f), /Cancelled/);
  assert.equal((await read(f, `inventory/${f.ingredientId}`)).stockOnHand, 10);
});

test("repeated completion deducts stock only once", async () => {
  const f = await fixture({ stock: 10, quantity: 2 });
  await complete(f);
  const result = await complete(f);
  assert.equal(result, "already-completed");
  assert.equal((await read(f, `inventory/${f.ingredientId}`)).stockOnHand, 8);
  const movements = await getDocs(collection(f.db, `${f.base}/inventory/${f.ingredientId}/movements`));
  assert.equal(movements.size, 1);
});

test("stocked products deduct finished stock, not recipe ingredients", async () => {
  const f = await fixture({
    mode: "stocked", recipe: [], stock: 10, menuStock: 5, quantity: 2
  });
  await complete(f);
  assert.equal((await read(f, "inventory/burger")).stockOnHand, 3);
  assert.equal((await read(f, `inventory/${f.ingredientId}`)).stockOnHand, 10);
  const movements = await getDocs(collection(f.db, `${f.base}/inventory/burger/movements`));
  assert.equal(movements.size, 1);
  assert.equal(movements.docs[0].data().type, "sale");
});

test("sales and kitchen listeners receive the same committed order lifecycle update", async () => {
  const f = await fixture({ status: "new" });
  const observed = new Promise((resolve, reject) => {
    let sales = null, kitchen = null, inventory = null;
    let stops = [];
    const timer = setTimeout(() => {
      stops.forEach(stop => stop());
      reject(new Error("Timed out waiting for synchronized sales, kitchen and inventory snapshots."));
    }, 10000);
    const check = () => {
      if (sales?.status === "completed" && kitchen?.status === "completed" && inventory?.stockOnHand === 8) {
        clearTimeout(timer);
        stops.forEach(stop => stop());
        resolve({ sales, kitchen, inventory });
      }
    };
    stops = [
      onSnapshot(doc(f.db, `${f.base}/sales/${f.id}`), snap => {
        sales = snap.exists() ? snap.data() : null;
        check();
      }, error => { clearTimeout(timer); stops.forEach(stop => stop()); reject(error); }),
      onSnapshot(doc(f.db, `${f.base}/kitchen/${f.id}`), snap => {
        kitchen = snap.exists() ? snap.data() : null;
        check();
      }, error => { clearTimeout(timer); stops.forEach(stop => stop()); reject(error); }),
      onSnapshot(doc(f.db, `${f.base}/inventory/${f.ingredientId}`), snap => {
        inventory = snap.exists() ? snap.data() : null;
        check();
      }, error => { clearTimeout(timer); stops.forEach(stop => stop()); reject(error); })
    ];
  });
  await updateOrderStatusTransaction({ db: f.db, store, orderId: f.id, status: "preparing", actorUid: "manager" });
  await updateOrderStatusTransaction({ db: f.db, store, orderId: f.id, status: "ready", actorUid: "manager" });
  await updateOrderStatusTransaction({ db: f.db, store, orderId: f.id, status: "completed", actorUid: "manager" });
  const { sales, kitchen, inventory } = await observed;
  assert.equal(sales.status, "completed");
  assert.equal(kitchen.status, "completed");
  assert.equal(inventory.stockOnHand, 8);
  assert.equal(sales.updatedBy, "manager");
  assert.equal(kitchen.updatedBy, "manager");
  assert.equal(sales.actorUid, kitchen.actorUid);
}, { timeout: 15000 });


test("cashier KDS item updates and order lifecycle stay synchronized across Sales and Kitchen", async () => {
  const f = await cashierFixture({ status: "new", quantity: 1 });
  await updateOrderStatusTransaction({
    db: f.db, store, orderId: f.id, status: "preparing", actorUid: "cashier"
  });
  const cooking = await updateKitchenItemStateTransaction({
    db: f.db, store, orderId: f.id, index: 0, status: "cooking",
    actorUid: "cashier", station: "Grill"
  });
  assert.equal(cooking.status, "preparing");
  const done = await updateKitchenItemStateTransaction({
    db: f.db, store, orderId: f.id, index: 0, status: "done",
    actorUid: "cashier", station: "Grill"
  });
  assert.equal(done.status, "ready");

  const sales = await read(f, `sales/${f.id}`);
  const kitchen = await read(f, `kitchen/${f.id}`);
  assert.equal(sales.status, "ready");
  assert.equal(kitchen.status, "ready");
  assert.equal(kitchen.kdsItemStates["0"].status, "done");
  assert.equal(kitchen.kdsItemStates["0"].station, "Grill");
  assert.equal(sales.updatedBy, "cashier");
  assert.equal(kitchen.updatedBy, "cashier");
  assert.deepEqual(sales.items, kitchen.items);

  await updateOrderStatusTransaction({
    db: f.db, store, orderId: f.id, status: "completed", actorUid: "cashier"
  });
  assert.equal((await read(f, `sales/${f.id}`)).status, "completed");
  assert.equal((await read(f, `kitchen/${f.id}`)).status, "completed");
  assert.equal((await read(f, `inventory/${f.ingredientId}`)).stockOnHand, 9);
  const movements = await getDocs(collection(f.db, `${f.base}/inventory/${f.ingredientId}/movements`));
  assert.equal(movements.size, 1);
  assert.equal(movements.docs[0].id, `sale_${f.id}`);
  assert.equal(movements.docs[0].data().productId, f.ingredientId);
}, { timeout: 15000 });

test("cashier can reject a new order with a synchronized terminal status", async () => {
  const f = await cashierFixture({ status: "new", quantity: 1 });
  await updateOrderStatusTransaction({
    db: f.db, store, orderId: f.id, status: "rejected", actorUid: "cashier",
    extraFields: { rejectionReason: "Kitchen overloaded" }
  });
  const sales = await read(f, `sales/${f.id}`);
  const kitchen = await read(f, `kitchen/${f.id}`);
  assert.equal(sales.status, "rejected");
  assert.equal(kitchen.status, "rejected");
  assert.equal(sales.rejectedBy, "cashier");
  assert.equal(sales.rejectionReason, "Kitchen overloaded");
  assert.equal((await read(f, `inventory/${f.ingredientId}`)).stockOnHand, 10);
});


test("cashier KDS recall reopens a ready order and resets selected item state", async () => {
  const f = await cashierFixture({ status: "ready", quantity: 1 });
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), `${f.base}/kitchen/${f.id}`), {
      kdsItemStates: { "0": { status: "done", station: "Grill" } }
    }, { merge: true });
  });
  await recallKitchenItemsTransaction({
    db: f.db, store, orderId: f.id, indexes: [0], actorUid: "cashier"
  });
  const sales = await read(f, `sales/${f.id}`);
  const kitchen = await read(f, `kitchen/${f.id}`);
  assert.equal(sales.status, "preparing");
  assert.equal(kitchen.status, "preparing");
  assert.equal(kitchen.kdsItemStates["0"].status, "queued");
  assert.ok(kitchen.recalledAt);
});


test("completion expands made-to-order sub-recipes and deducts stocked prep components", async () => {
  const id = `nested-recipe-${++sequence}`;
  const db = env.authenticatedContext("manager").firestore();
  const base = `stores/${store}`;
  await env.withSecurityRulesDisabled(async ctx => {
    const admin = ctx.firestore();
    await setDoc(doc(admin, `${base}/inventory/combo`), {
      name: "Prep Combo", isMenuItem: true, active: true,
      stockMode: "made_to_order", recipe: [
        { ingredientId: "sauce-prep", quantity: 1, unit: "portion" },
        { ingredientId: "stocked-patty", quantity: 2, unit: "portion" }
      ]
    });
    await setDoc(doc(admin, `${base}/inventory/sauce-prep`), {
      name: "Sauce Prep", recordType: "sub_recipe", active: true,
      stockMode: "made_to_order", unit: "portion",
      recipe: [{ ingredientId: "mayo", quantity: 3, unit: "ml" }]
    });
    await setDoc(doc(admin, `${base}/inventory/stocked-patty`), {
      name: "Prepared Patty", recordType: "sub_recipe", active: true,
      stockMode: "stocked", unit: "portion", stockOnHand: 5
    });
    await setDoc(doc(admin, `${base}/inventory/mayo`), {
      name: "Mayonnaise", recordType: "raw_material", active: true,
      unit: "ml", stockOnHand: 20
    });
    const items = [{
      id: "combo", productId: "combo", name: "Prep Combo", quantity: 1,
      stockMode: "made_to_order",
      recipe: [
        { ingredientId: "sauce-prep", quantity: 1, unit: "portion" },
        { ingredientId: "stocked-patty", quantity: 2, unit: "portion" }
      ]
    }];
    await setDoc(doc(admin, `${base}/sales/${id}`), {
      orderNumber: id, status: "ready", items, total: 100
    });
    await setDoc(doc(admin, `${base}/kitchen/${id}`), {
      orderNumber: id, status: "ready", items, total: 100
    });
  });

  await updateOrderStatusTransaction({ db, store, orderId: id, status: "completed", actorUid: "manager" });
  assert.equal((await read({ db, base }, "inventory/mayo")).stockOnHand, 17);
  assert.equal((await read({ db, base }, "inventory/stocked-patty")).stockOnHand, 3);
  assert.equal((await read({ db, base }, "inventory/sauce-prep")).stockOnHand, undefined);
  const mayoMoves = await getDocs(collection(db, `${base}/inventory/mayo/movements`));
  const pattyMoves = await getDocs(collection(db, `${base}/inventory/stocked-patty/movements`));
  assert.equal(mayoMoves.docs[0].data().type, "recipe_sale");
  assert.equal(pattyMoves.docs[0].data().type, "sale");
});
