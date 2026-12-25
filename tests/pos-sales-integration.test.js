import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { collection, doc, getDoc, onSnapshot, setDoc } from "firebase/firestore";
import { createPosOrderTransaction } from "../src/services/posOrderTransactions.js";

const projectId = "burgr-labb-gs";
const store = "burgr-labb";
let env;
let sequence = 0;

const cashierPermissions = Object.fromEntries(
  ["sales", "kitchen", "inventory", "guests", "admin"]
    .map(module => [module, { read: true, write: true, manage: false, auditRead: true }])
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
    const admin = context.firestore();
    await setDoc(doc(admin, `stores/${store}/members/cashier`), {
      active: true,
      role: "cashier",
      permissions: cashierPermissions
    });
    await setDoc(doc(admin, `stores/${store}/inventory/bun`), {
      name: "Bun", recordType: "raw_material", active: true,
      unit: "piece", costPrice: 5, stockOnHand: 100
    });
  });
});

after(async () => { await env?.cleanup(); });

async function fixture({ price = 50, modifiers = [], addOns = [] } = {}) {
  const productId = `pos-burger-${++sequence}`;
  await env.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), `stores/${store}/inventory/${productId}`), {
      name: "Classic Burger",
      isMenuItem: true,
      active: true,
      sellingPrice: price,
      stockMode: "made_to_order",
      recipe: [{ ingredientId: "bun", quantity: 1, unit: "piece" }],
      modifierGroups: modifiers,
      addOnGroups: addOns
    });
  });
  return productId;
}

test("cashier creates a linked POS sales order and kitchen ticket with authoritative menu pricing", async () => {
  const productId = await fixture({ price: 50 });
  const db = env.authenticatedContext("cashier").firestore();
  const result = await createPosOrderTransaction({
    db, store, actorUid: "cashier", channel: "Dine-In", tableNumber: "T1",
    customerName: "Walk-in",
    cart: [{ id: productId, quantity: 2, unitPrice: 1, basePrice: 1 }]
  });

  const sales = (await getDoc(doc(db, `stores/${store}/sales/${result.orderId}`))).data();
  const kitchen = (await getDoc(doc(db, `stores/${store}/kitchen/${result.orderId}`))).data();
  assert.equal(result.total, 100);
  assert.equal(sales.total, 100);
  assert.equal(sales.subtotal, 100);
  assert.equal(sales.paymentStatus, "unpaid");
  assert.equal(sales.amountPaid, 0);
  assert.equal(sales.amountTendered, 0);
  assert.equal(sales.balanceDue, 100);
  assert.equal(sales.ledgerRecordId, null);
  assert.equal(sales.items[0].price, 50);
  assert.equal(sales.items[0].recipe[0].ingredientId, "bun");
  assert.equal(sales.createdBy, "cashier");
  assert.equal(sales.updatedBy, "cashier");
  assert.equal(sales.actorUid, "cashier");
  assert.equal(sales.storeId, store);
  assert.equal(sales.schemaVersion, 1);
  assert.equal(kitchen.salesOrderId, result.orderId);
  assert.equal(kitchen.total, sales.total);
  assert.deepEqual(kitchen.items, sales.items);
});

test("configured modifiers and add-ons are repriced from the live menu configuration", async () => {
  const productId = await fixture({
    price: 50,
    modifiers: [{ id: "size", name: "Size", required: true, options: [{ name: "Large", priceDelta: 15 }] }],
    addOns: [{ id: "extras", name: "Extras", options: [{ name: "Cheese", price: 10 }] }]
  });
  const db = env.authenticatedContext("cashier").firestore();
  const result = await createPosOrderTransaction({
    db, store, actorUid: "cashier", channel: "Takeout",
    cart: [{
      id: productId, quantity: 2,
      choices: { size: { name: "Large", priceDelta: 999 } },
      extras: { Cheese: { quantity: 1, price: 999 } }
    }]
  });
  const sales = (await getDoc(doc(db, `stores/${store}/sales/${result.orderId}`))).data();
  assert.equal(sales.total, 150);
  assert.equal(sales.items[0].price, 75);
  assert.equal(sales.items[0].modifiers[0].priceDelta, 15);
  assert.equal(sales.items[0].addOns[0].price, 10);
});

test("cashier cannot submit unknown modifiers or add-ons", async () => {
  const productId = await fixture({ price: 50 });
  const db = env.authenticatedContext("cashier").firestore();
  await assert.rejects(() => createPosOrderTransaction({
    db, store, actorUid: "cashier", channel: "Takeout",
    cart: [{ id: productId, quantity: 1, choices: { forged: { name: "Free" } } }]
  }), /unknown modifier group/);
  await assert.rejects(() => createPosOrderTransaction({
    db, store, actorUid: "cashier", channel: "Takeout",
    cart: [{ id: productId, quantity: 1, extras: { "Free Cheese": { quantity: 1, price: 0 } } }]
  }), /no longer configured/);
});

test("dine-in order requires a table and missing menu items cannot be sold", async () => {
  const db = env.authenticatedContext("cashier").firestore();
  await assert.rejects(() => createPosOrderTransaction({
    db, store, actorUid: "cashier", channel: "Dine-In", cart: [{ id: "missing", quantity: 1 }]
  }), /Select a table/);
  await assert.rejects(() => createPosOrderTransaction({
    db, store, actorUid: "cashier", channel: "Takeout",
    cart: [{ id: "missing", quantity: 1 }]
  }), /no longer exists/);
});


test("new POS orders appear on the live Kitchen Display Firestore feed", async () => {
  const productId = await fixture({
    price: 50,
    addOns: [{ id: "extras", name: "Extras", options: [{ name: "Cheese", price: 10 }] }]
  });
  const db = env.authenticatedContext("cashier").firestore();
  const result = await createPosOrderTransaction({
    db, store, actorUid: "cashier", channel: "Takeout",
    customerName: "KDS Feed Check", queueReference: "Q-104",
    cart: [{
      id: productId, quantity: 1, kitchenNote: "Prepare separately",
      extras: { Cheese: { quantity: 2, price: 999 } }, removals: ["Onions"]
    }]
  });

  const ticket = await new Promise((resolve, reject) => {
    let stop = () => {};
    const timeout = setTimeout(() => {
      stop();
      reject(new Error("Timed out waiting for the POS order on the live KDS feed."));
    }, 10000);
    stop = onSnapshot(collection(db, `stores/${store}/kitchen`), snapshot => {
      const found = snapshot.docs.find(item => item.id === result.orderId);
      if (found) {
        clearTimeout(timeout);
        stop();
        resolve({ id: found.id, data: found.data() });
      }
    }, error => {
      clearTimeout(timeout);
      stop();
      reject(error);
    });
  });

  assert.equal(ticket.id, result.orderId);
  assert.equal(ticket.data.salesOrderId, result.orderId);
  assert.equal(ticket.data.orderNumber, result.orderNumber);
  assert.equal(ticket.data.channel, "Takeout");
  assert.equal(ticket.data.serviceType, "Takeout");
  assert.equal(ticket.data.queueReference, "Q-104");
  assert.equal(ticket.data.customerName, "KDS Feed Check");
  assert.equal(ticket.data.status, "new");
  assert.equal(ticket.data.items[0].name, "Classic Burger");
  assert.equal(ticket.data.items[0].status, "new");
  assert.equal(ticket.data.items[0].station, "Assembly / Expo");
  assert.equal(ticket.data.items[0].notes, "Prepare separately");
  assert.equal(ticket.data.items[0].addOns[0].quantity, 2);
  assert.deepEqual(ticket.data.items[0].removals, ["Onions"]);
}, { timeout: 15000 });


test("POS snapshots a validated flattened BOM from nested sub-recipes", async () => {
  const productId = await fixture({ price: 80 });
  await env.withSecurityRulesDisabled(async context => {
    const admin = context.firestore();
    await setDoc(doc(admin, `stores/${store}/inventory/sauce-base`), {
      name: "Sauce Base", recordType: "raw_material", active: true,
      unit: "ml", costPrice: 0.5, stockOnHand: 100
    });
    await setDoc(doc(admin, `stores/${store}/inventory/sauce-prep`), {
      name: "Sauce Prep", recordType: "sub_recipe", active: true,
      stockMode: "made_to_order", unit: "portion",
      recipe: [{ ingredientId: "sauce-base", quantity: 2, unit: "ml", role: "Core" }],
      recipeVersionId: "sauce-v3", recipeVersionNumber: 3
    });
    await setDoc(doc(admin, `stores/${store}/inventory/${productId}`), {
      recipe: [
        { ingredientId: "bun", quantity: 1, unit: "piece", role: "Core" },
        { ingredientId: "sauce-prep", quantity: 1, unit: "portion", role: "Sauce" }
      ],
      recipeVersionId: "burger-v4", recipeVersionNumber: 4, recipeYieldUnit: "portion"
    }, { merge: true });
  });
  const db = env.authenticatedContext("cashier").firestore();
  const result = await createPosOrderTransaction({
    db, store, actorUid: "cashier", channel: "Takeout",
    cart: [{ id: productId, quantity: 1 }]
  });
  const sales = (await getDoc(doc(db, `stores/${store}/sales/${result.orderId}`))).data();
  const recipe = sales.items[0].recipe;
  assert.deepEqual(recipe.map(line => line.ingredientId).sort(), ["bun", "sauce-base"]);
  assert.equal(recipe.find(line => line.ingredientId === "sauce-base").quantity, 2);
  assert.equal(sales.items[0].recipeComponents.some(line => line.ingredientId === "sauce-prep"), true);
  assert.equal(sales.items[0].recipeVersionId, "burger-v4");
  assert.equal(sales.items[0].recipeVersionNumber, 4);
  assert.equal(sales.items[0].recipeCostSnapshot, 6);
});

test("POS rejects missing, inactive, mismatched-unit and circular recipe links", async () => {
  const productId = await fixture({ price: 50 });
  const db = env.authenticatedContext("cashier").firestore();
  await env.withSecurityRulesDisabled(async context => {
    const admin = context.firestore();
    await setDoc(doc(admin, `stores/${store}/inventory/${productId}`), {
      recipe: [{ ingredientId: "missing-component", quantity: 1, unit: "piece" }]
    }, { merge: true });
  });
  await assert.rejects(() => createPosOrderTransaction({
    db, store, actorUid: "cashier", channel: "Takeout", cart: [{ id: productId, quantity: 1 }]
  }), /no longer exists/);

  await env.withSecurityRulesDisabled(async context => {
    const admin = context.firestore();
    await setDoc(doc(admin, `stores/${store}/inventory/inactive-bun`), {
      name: "Inactive Bun", recordType: "raw_material", active: false, unit: "piece", stockOnHand: 10
    });
    await setDoc(doc(admin, `stores/${store}/inventory/${productId}`), {
      recipe: [{ ingredientId: "inactive-bun", quantity: 1, unit: "piece" }]
    }, { merge: true });
  });
  await assert.rejects(() => createPosOrderTransaction({
    db, store, actorUid: "cashier", channel: "Takeout", cart: [{ id: productId, quantity: 1 }]
  }), /inactive/);

  await env.withSecurityRulesDisabled(async context => {
    const admin = context.firestore();
    await setDoc(doc(admin, `stores/${store}/inventory/${productId}`), {
      recipe: [{ ingredientId: "bun", quantity: 1, unit: "kg" }]
    }, { merge: true });
  });
  await assert.rejects(() => createPosOrderTransaction({
    db, store, actorUid: "cashier", channel: "Takeout", cart: [{ id: productId, quantity: 1 }]
  }), /unit/);

  await env.withSecurityRulesDisabled(async context => {
    const admin = context.firestore();
    await setDoc(doc(admin, `stores/${store}/inventory/sub-a`), {
      name: "Sub A", recordType: "sub_recipe", active: true, stockMode: "made_to_order",
      unit: "portion", recipe: [{ ingredientId: "sub-b", quantity: 1, unit: "portion" }]
    });
    await setDoc(doc(admin, `stores/${store}/inventory/sub-b`), {
      name: "Sub B", recordType: "sub_recipe", active: true, stockMode: "made_to_order",
      unit: "portion", recipe: [{ ingredientId: "sub-a", quantity: 1, unit: "portion" }]
    });
    await setDoc(doc(admin, `stores/${store}/inventory/${productId}`), {
      recipe: [{ ingredientId: "sub-a", quantity: 1, unit: "portion" }]
    }, { merge: true });
  });
  await assert.rejects(() => createPosOrderTransaction({
    db, store, actorUid: "cashier", channel: "Takeout", cart: [{ id: productId, quantity: 1 }]
  }), /circular/);
});


test("POS snapshots stocked sub-recipes as prep inventory components", async () => {
  const productId = await fixture({ price: 90 });
  await env.withSecurityRulesDisabled(async context => {
    const admin = context.firestore();
    await setDoc(doc(admin, `stores/${store}/inventory/prepared-patty`), {
      name: "Prepared Patty", recordType: "sub_recipe", active: true,
      stockMode: "stocked", unit: "portion", stockOnHand: 5
    });
    await setDoc(doc(admin, `stores/${store}/inventory/${productId}`), {
      recipe: [{ ingredientId: "prepared-patty", quantity: 2, unit: "portion" }]
    }, { merge: true });
  });
  const db = env.authenticatedContext("cashier").firestore();
  const result = await createPosOrderTransaction({
    db, store, actorUid: "cashier", channel: "Takeout",
    cart: [{ id: productId, quantity: 1 }]
  });
  const sales = (await getDoc(doc(db, `stores/${store}/sales/${result.orderId}`))).data();
  assert.equal(sales.items[0].recipe.length, 1);
  assert.equal(sales.items[0].recipe[0].ingredientId, "prepared-patty");
  assert.equal(sales.items[0].recipe[0].recordType, "sub_recipe");
  assert.equal(sales.items[0].recipe[0].stockMode, "stocked");
  assert.equal(sales.items[0].recipe[0].quantity, 2);
});


test("POS persists promotion, voucher and VAT-inclusive amounts from one pricing snapshot", async () => {
  const productId = await fixture({ price: 112 });
  await env.withSecurityRulesDisabled(async context => {
    const admin = context.firestore();
    await setDoc(doc(admin, `stores/${store}/promotions/burger-ten`), {
      name: "Burger 10% off", status: "active", applicationMode: "automatic",
      discountType: "percentage", discountValue: 10,
      productIds: [productId], stackable: true, priority: 10
    });
    await setDoc(doc(admin, `stores/${store}/promotions/vouchers/records/TAKE5`), {
      status: "active", discountType: "fixed", discountValue: 5,
      minimumSpend: 0, maxRedemptions: 10, usedCount: 0, usedBy: [], stackable: true
    });
    await setDoc(doc(admin, `stores/${store}/posSettings/tax`), {
      taxRegime: "vat_registered", vatRate: 0.12,
      priceTaxInclusive: true, percentageTaxRate: null
    });
  });
  const db = env.authenticatedContext("cashier").firestore();
  const result = await createPosOrderTransaction({
    db, store, actorUid: "cashier", channel: "Takeout",
    cart: [{ id: productId, quantity: 1 }],
    promotionIds: ["burger-ten"], voucherCode: "TAKE5"
  });
  const sale = (await getDoc(doc(db, `stores/${store}/sales/${result.orderId}`))).data();
  const voucher = (await getDoc(doc(db, `stores/${store}/promotions/vouchers/records/TAKE5`))).data();
  assert.equal(sale.subtotal, 112);
  assert.equal(sale.promoDiscount, 11.2);
  assert.equal(sale.voucherDiscount, 5);
  assert.equal(sale.discountAmount, 16.2);
  assert.equal(sale.net_amount, 95.8);
  assert.equal(sale.taxBreakdown.outputVat, 10.26);
  assert.equal(sale.customerTaxAmount, 0);
  assert.equal(sale.netRevenue, 85.54);
  assert.equal(sale.total, 95.8);
  assert.equal(sale.items[0].discount_amount, 16.2);
  assert.equal(voucher.usedCount, 1);
});

test("POS adds VAT to customer due when configured prices are VAT-exclusive", async () => {
  const productId = await fixture({ price: 100 });
  await env.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), `stores/${store}/posSettings/tax`), {
      taxRegime: "vat_registered", vatRate: 0.12,
      priceTaxInclusive: false, percentageTaxRate: null
    });
  });
  const db = env.authenticatedContext("cashier").firestore();
  const result = await createPosOrderTransaction({
    db, store, actorUid: "cashier", channel: "Takeout",
    cart: [{ id: productId, quantity: 1 }]
  });
  const sale = (await getDoc(doc(db, `stores/${store}/sales/${result.orderId}`))).data();
  assert.equal(sale.net_amount, 100);
  assert.equal(sale.taxBreakdown.outputVat, 12);
  assert.equal(sale.customerTaxAmount, 12);
  assert.equal(sale.total, 112);
});
