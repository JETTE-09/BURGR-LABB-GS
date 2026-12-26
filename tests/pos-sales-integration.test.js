import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { collection, doc, getDoc, getDocs, onSnapshot, setDoc } from "firebase/firestore";
import { createPosOrderTransaction } from "../src/services/posOrderTransactions.js";
import { updateOrderStatusTransaction } from "../src/services/orderTransactions.js";
import { buildGuestPurchaseHistory } from "../src/services/guestPurchaseHistory.js";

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
    await setDoc(doc(context.firestore(), `stores/${store}/members/cashier`), {
      active: true,
      role: "cashier",
      permissions: cashierPermissions
    });
    await setDoc(doc(context.firestore(), `stores/${store}/members/owner`), {
      active: true,
      role: "owner",
      permissions: {}
    });
  });
});

after(async () => { await env?.cleanup(); });

async function fixture({ price = 50, modifiers = [], addOns = [], recipe = [{ ingredientId: "bun", quantity: 1, unit: "piece" }], ingredient = { name: "Burger Bun", recordType: "raw_material", unit: "piece", stockOnHand: 100 } } = {}) {
  const productId = `pos-burger-${++sequence}`;
  await env.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), `stores/${store}/inventory/${productId}`), {
      name: "Classic Burger",
      isMenuItem: true,
      active: true,
      sellingPrice: price,
      stockMode: "made_to_order",
      recipe,
      modifierGroups: modifiers,
      addOnGroups: addOns
    });
    const now = new Date("2026-12-25T00:00:00.000Z");
    await setDoc(doc(context.firestore(), `stores/${store}/inventory/bun`), {
      ...ingredient, createdAt: now, createdBy: "cashier", updatedAt: now,
      updatedBy: "cashier", schemaVersion: 1, storeId: store
    });
  });
  return productId;
}

test("sales-authorized owner can record a POS cash payment and settle the drawer", async () => {
  const productId = await fixture({ price: 50 });
  await env.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), `stores/${store}/finance/cashSessions/records/pos-owner-shift`), {
      cashierUid: "owner", cashierName: "Owner", terminalId: "owner-register",
      status: "open", businessDate: "2026-12-26"
    });
  });
  const db = env.authenticatedContext("owner").firestore();
  const result = await createPosOrderTransaction({
    db, store, actorUid: "owner", channel: "Takeout",
    cart: [{ id: productId, quantity: 1 }],
    payment: { type: "cash", amount: 60 }
  });
  const sale = (await getDoc(doc(db, `stores/${store}/sales/${result.orderId}`))).data();
  const payment = (await getDoc(doc(db, `stores/${store}/sales/${result.orderId}/payments/${sale.lastPaymentId}`))).data();
  const shift = (await getDoc(doc(db, `stores/${store}/finance/cashSessions/records/pos-owner-shift`))).data();
  const ledger = (await getDoc(doc(db, `stores/${store}/finance/salesLedger/records/${result.orderId}`))).data();
  assert.equal(sale.paymentStatus, "paid");
  assert.equal(payment.status, "captured");
  assert.equal(payment.amountApplied, 50);
  assert.equal(shift.cashSales, 50);
  assert.equal(shift.lastPosSaleId, result.orderId);
  assert.equal(ledger.tenderTotal, 50);
  assert.equal(ledger.shiftId, "pos-owner-shift");
  await env.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), `stores/${store}/finance/cashSessions/records/pos-owner-shift`), { status: "closed" }, { merge: true });
  });
});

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


test("POS snapshots authoritative ingredient names and inventory units from live raw-material records", async () => {
  const productId = await fixture();
  const db = env.authenticatedContext("cashier").firestore();
  const result = await createPosOrderTransaction({
    db, store, actorUid: "cashier", channel: "Takeout",
    cart: [{ id: productId, quantity: 1 }]
  });
  const sales = (await getDoc(doc(db, `stores/${store}/sales/${result.orderId}`))).data();
  assert.deepEqual(sales.items[0].recipe, [{
    ingredientId: "bun", ingredientName: "Burger Bun", quantity: 1, unit: "piece", unitCost: null
  }]);
});

test("POS rejects a recipe that references a missing inventory ingredient", async () => {
  const productId = await fixture({
    recipe: [{ ingredientId: "missing-bun", quantity: 1, unit: "piece" }]
  });
  const db = env.authenticatedContext("cashier").firestore();
  await assert.rejects(() => createPosOrderTransaction({
    db, store, actorUid: "cashier", channel: "Takeout",
    cart: [{ id: productId, quantity: 1 }]
  }), /ingredient is missing from inventory/);
});

test("POS rejects recipe unit mismatches and ingredients without counted stock", async () => {
  const mismatch = await fixture({
    recipe: [{ ingredientId: "bun", quantity: 0.1, unit: "kg" }]
  });
  const db = env.authenticatedContext("cashier").firestore();
  await assert.rejects(() => createPosOrderTransaction({
    db, store, actorUid: "cashier", channel: "Takeout",
    cart: [{ id: mismatch, quantity: 1 }]
  }), /does not match its inventory unit/);

  const uncounted = await fixture({
    ingredient: { name: "Burger Bun", recordType: "raw_material", unit: "piece" }
  });
  await assert.rejects(() => createPosOrderTransaction({
    db, store, actorUid: "cashier", channel: "Takeout",
    cart: [{ id: uncounted, quantity: 1 }]
  }), /valid counted stock balance/);
});


test("POS applies eligible active promotions to the persisted Sales and Kitchen totals", async () => {
  const productId = await fixture({ price: 100 });
  await env.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), `stores/${store}/promotions/takeout-ten-percent`), {
      name: "Takeout offer", status: "active", applicationMode: "automatic",
      discountType: "percentage", discountValue: 10, channels: ["Takeout"],
      stackable: false, priority: 1
    });
  });
  const db = env.authenticatedContext("cashier").firestore();
  const result = await createPosOrderTransaction({
    db, store, actorUid: "cashier", channel: "Takeout",
    cart: [{ id: productId, quantity: 1 }]
  });
  const sales = (await getDoc(doc(db, `stores/${store}/sales/${result.orderId}`))).data();
  const kitchen = (await getDoc(doc(db, `stores/${store}/kitchen/${result.orderId}`))).data();
  assert.equal(result.subtotal, 100);
  assert.equal(result.discountAmount, 10);
  assert.equal(result.total, 90);
  assert.equal(sales.discountAmount, 10);
  assert.equal(sales.total, 90);
  assert.equal(sales.appliedPromotions[0].id, "takeout-ten-percent");
  assert.equal(kitchen.total, sales.total);
  assert.deepEqual(kitchen.appliedPromotions, sales.appliedPromotions);
  assert.equal(sales.taxBreakdown.status, "not_configured");
  assert.equal(sales.taxBreakdown.amount, null);
  await env.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), `stores/${store}/promotions/takeout-ten-percent`), {
      status: "paused"
    }, { merge: true });
  });
});

test("POS does not apply a promotion outside its configured order channel", async () => {
  const productId = await fixture({ price: 100 });
  await env.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), `stores/${store}/promotions/dine-in-only`), {
      name: "Dine-in offer", status: "active", applicationMode: "automatic",
      discountType: "fixed", discountValue: 20, channels: ["Dine-In"]
    });
  });
  const db = env.authenticatedContext("cashier").firestore();
  const result = await createPosOrderTransaction({
    db, store, actorUid: "cashier", channel: "Takeout",
    cart: [{ id: productId, quantity: 1 }]
  });
  assert.equal(result.discountAmount, 0);
  assert.equal(result.total, 100);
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



test("POS captures a tender atomically with the Sales and Kitchen order", async () => {
  const productId = await fixture({ price: 50 });
  await env.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), `stores/${store}/finance/cashSessions/records/pos-wallet-shift`), {
      cashierUid: "cashier", cashierName: "Cashier", terminalId: "tablet-register-02",
      status: "open", cashSales: 0, businessDate: "2026-12-26"
    });
  });
  const db = env.authenticatedContext("cashier").firestore();
  const result = await createPosOrderTransaction({
    db, store, actorUid: "cashier", channel: "Takeout",
    cart: [{ id: productId, quantity: 1 }],
    payment: { type: "gcash", amount: 50, referenceNumber: "GC-POS-001" }
  });
  const sales = (await getDoc(doc(db, `stores/${store}/sales/${result.orderId}`))).data();
  const kitchen = (await getDoc(doc(db, `stores/${store}/kitchen/${result.orderId}`))).data();
  const payment = (await getDoc(doc(db, `stores/${store}/sales/${result.orderId}/payments/${sales.lastPaymentId}`))).data();
  assert.equal(result.paymentStatus, "paid");
  assert.equal(result.changeDue, 0);
  assert.equal(sales.paymentStatus, "paid");
  assert.equal(sales.paidAmount, 50);
  assert.equal(sales.balanceDue, 0);
  assert.equal(sales.paymentMethod, "gcash");
  assert.equal(kitchen.paymentStatus, "paid");
  assert.equal(kitchen.paidAmount, sales.paidAmount);
  assert.equal(payment.salesOrderId, result.orderId);
  assert.equal(payment.amountTendered, 50);
  assert.equal(payment.amountApplied, 50);
  assert.equal(payment.changeDue, 0);
  assert.equal(payment.status, "captured");
  let ledger;
  await env.withSecurityRulesDisabled(async context => {
    ledger = (await getDoc(doc(context.firestore(), `stores/${store}/finance/salesLedger/records/${result.orderId}`))).data();
  });
  assert.equal(ledger.sourceSaleId, result.orderId);
  assert.equal(ledger.tenderTotal, 50);
  assert.equal(ledger.tenders[0].type, "gcash");
  assert.equal(ledger.tenders[0].referenceNumber, "GC-POS-001");
  assert.equal(ledger.shiftId, "pos-wallet-shift");
  assert.equal(ledger.terminalId, "tablet-register-02");
  assert.equal(ledger.amountDue, sales.total);
  assert.equal(ledger.netSales, sales.total);
  assert.equal(ledger.cashierId, "cashier");
  assert.equal(ledger.sourceModule, "pos");
  assert.equal(ledger.tenders.length, 1);
  assert.equal(ledger.tenders[0].amount, payment.amountApplied);
  assert.equal(ledger.tenderTotal, payment.amountApplied);
  const shift = (await getDoc(doc(db, `stores/${store}/finance/cashSessions/records/pos-wallet-shift`))).data();
  assert.equal(shift.cashSales || 0, 0, "non-cash tender must not increase drawer cash sales");
  await env.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), `stores/${store}/finance/cashSessions/records/pos-wallet-shift`), { status: "closed" }, { merge: true });
  });
});

test("cash POS checkout posts the ledger and updates only the signed-in cashier's active drawer", async () => {
  const productId = await fixture({ price: 50 });
  await env.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), `stores/${store}/finance/cashSessions/records/pos-main-shift`), {
      cashierUid: "cashier", cashierName: "Cashier", terminalId: "main-register",
      status: "open", businessDate: "2026-12-26"
    });
  });
  const db = env.authenticatedContext("cashier").firestore();
  const result = await createPosOrderTransaction({
    db, store, actorUid: "cashier", channel: "Takeout",
    cart: [{ id: productId, quantity: 1 }],
    payment: { type: "cash", amount: 60 }
  });
  let ledger;
  await env.withSecurityRulesDisabled(async context => {
    ledger = (await getDoc(doc(context.firestore(), `stores/${store}/finance/salesLedger/records/${result.orderId}`))).data();
  });
  const shift = (await getDoc(doc(db, `stores/${store}/finance/cashSessions/records/pos-main-shift`))).data();
  assert.equal(result.changeDue, 10);
  assert.equal(ledger.shiftId, "pos-main-shift");
  assert.equal(ledger.tenderTotal, 50);
  assert.equal(ledger.tenders[0].type, "cash");
  assert.equal(shift.cashSales, 50);
  assert.equal(shift.lastPosSaleId, result.orderId);
  await env.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), `stores/${store}/finance/cashSessions/records/pos-main-shift`), { status: "closed" }, { merge: true });
  });
});

test("cash POS checkout rejects a missing cashier-owned active shift before creating an order", async () => {
  const productId = await fixture({ price: 50 });
  const db = env.authenticatedContext("cashier").firestore();
  await assert.rejects(() => createPosOrderTransaction({
    db, store, actorUid: "cashier", channel: "Takeout",
    cart: [{ id: productId, quantity: 1 }],
    payment: { type: "cash", amount: 50 }
  }), /requires one open cashier shift/);
});

test("non-cash POS checkout also requires a real cashier shift for terminal attribution", async () => {
  const productId = await fixture({ price: 50 });
  const db = env.authenticatedContext("cashier").firestore();
  await assert.rejects(() => createPosOrderTransaction({
    db, store, actorUid: "cashier", channel: "Takeout",
    cart: [{ id: productId, quantity: 1 }],
    payment: { type: "gcash", amount: 50, referenceNumber: "GC-NO-SHIFT" }
  }), /requires one open cashier shift/);
});

test("POS rejects incomplete non-cash tender details before creating an order", async () => {
  const productId = await fixture({ price: 50 });
  const db = env.authenticatedContext("cashier").firestore();
  await assert.rejects(() => createPosOrderTransaction({
    db, store, actorUid: "cashier", channel: "Takeout",
    cart: [{ id: productId, quantity: 1 }],
    payment: { type: "gcash", amount: 50 }
  }), /reference number is required/);
  await assert.rejects(() => createPosOrderTransaction({
    db, store, actorUid: "cashier", channel: "Takeout",
    cart: [{ id: productId, quantity: 1 }],
    payment: { type: "card", amount: 50, network: "Visa", last4: "12", approvalCode: "A123" }
  }), /last four digits and approval code are required/);
});

test("every configured POS order channel creates matching Sales and Kitchen records", async () => {
  const channels = ["Dine-In", "Takeout", "Pickup", "In-House Delivery", "GrabFood", "Foodpanda"];
  const db = env.authenticatedContext("cashier").firestore();
  for (const channel of channels) {
    const productId = await fixture({ price: 50 });
    const result = await createPosOrderTransaction({
      db, store, actorUid: "cashier", channel,
      tableNumber: channel === "Dine-In" ? "T1" : "",
      queueReference: `EXT-${channel.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 8)}`,
      cart: [{ id: productId, quantity: 1 }]
    });
    const sales = (await getDoc(doc(db, `stores/${store}/sales/${result.orderId}`))).data();
    const kitchen = (await getDoc(doc(db, `stores/${store}/kitchen/${result.orderId}`))).data();
    assert.equal(sales.channel, channel);
    assert.equal(sales.serviceType, channel);
    assert.equal(kitchen.channel, channel);
    assert.equal(kitchen.serviceType, channel);
    assert.equal(kitchen.salesOrderId, result.orderId);
    assert.deepEqual(kitchen.items, sales.items);
    assert.equal(kitchen.queueReference, sales.queueReference);
  }
});



test("completed POS orders appear once in the linked guest purchase history", async () => {
  const productId = await fixture({ price: 50 });
  const guestId = `guest-history-${++sequence}`;
  await env.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), `stores/${store}/guests/${guestId}`), {
      name: "Guest History Test", phone: "09170000000"
    });
  });
  const db = env.authenticatedContext("cashier").firestore();
  const order = await createPosOrderTransaction({
    db, store, actorUid: "cashier", channel: "Takeout",
    guestId, customerName: "Guest History Test",
    cart: [{ id: productId, quantity: 1 }]
  });
  await updateOrderStatusTransaction({ db, store, orderId: order.orderId, status: "preparing", actorUid: "cashier" });
  await updateOrderStatusTransaction({ db, store, orderId: order.orderId, status: "ready", actorUid: "cashier" });
  await updateOrderStatusTransaction({ db, store, orderId: order.orderId, status: "completed", actorUid: "cashier" });
  const sale = (await getDoc(doc(db, `stores/${store}/sales/${order.orderId}`))).data();
  const history = buildGuestPurchaseHistory([sale]);
  assert.equal(sale.status, "completed");
  assert.equal(sale.guestId, guestId);
  assert.equal(history[guestId].orderCount, 1);
  assert.equal(history[guestId].totalSpend, sale.total);
  assert.equal(history[guestId].latestOrders[0].orderNumber, sale.orderNumber);
});



test("paid POS reconciliation links one captured payment, one ledger tender and the correct cash drawer", async () => {
  const productId = await fixture({ price: 125 });
  await env.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), `stores/${store}/finance/cashSessions/records/reconcile-shift`), {
      cashierUid: "cashier", cashierName: "Cashier", terminalId: "reconcile-register",
      status: "open", cashSales: 0, businessDate: "2026-12-26"
    });
  });

  const db = env.authenticatedContext("cashier").firestore();
  const result = await createPosOrderTransaction({
    db, store, actorUid: "cashier", channel: "Takeout",
    cart: [{ id: productId, quantity: 1 }],
    payment: { type: "cash", amount: 200 }
  });

  const saleRef = doc(db, `stores/${store}/sales/${result.orderId}`);
  const sale = (await getDoc(saleRef)).data();
  const payments = await getDocs(collection(db, `stores/${store}/sales/${result.orderId}/payments`));
  const payment = payments.docs[0]?.data();
  const kitchen = (await getDoc(doc(db, `stores/${store}/kitchen/${result.orderId}`))).data();
  const shift = (await getDoc(doc(db, `stores/${store}/finance/cashSessions/records/reconcile-shift`))).data();
  let ledger;
  await env.withSecurityRulesDisabled(async context => {
    ledger = (await getDoc(doc(context.firestore(), `stores/${store}/finance/salesLedger/records/${result.orderId}`))).data();
  });

  assert.equal(payments.size, 1, "one POS checkout must create exactly one payment record");
  assert.equal(sale.paymentStatus, "paid");
  assert.equal(sale.paidAmount, sale.total);
  assert.equal(sale.balanceDue, 0);
  assert.equal(sale.lastPaymentId, payments.docs[0].id);
  assert.equal(payment.paymentId, sale.lastPaymentId);
  assert.equal(payment.salesOrderId, result.orderId);
  assert.equal(payment.orderNumber, sale.orderNumber);
  assert.equal(payment.status, "captured");
  assert.equal(payment.type, "cash");
  assert.equal(payment.amountTendered, 200);
  assert.equal(payment.amountApplied, sale.total);
  assert.equal(payment.changeDue, 200 - sale.total);
  assert.equal(kitchen.salesOrderId, result.orderId);
  assert.equal(kitchen.paymentStatus, sale.paymentStatus);
  assert.equal(kitchen.paidAmount, sale.paidAmount);
  assert.equal(ledger.sourceSaleId, result.orderId);
  assert.equal(ledger.transactionId, result.orderId);
  assert.equal(ledger.status, "completed");
  assert.equal(ledger.amountDue, sale.total);
  assert.equal(ledger.netSales, sale.total);
  assert.equal(ledger.tenderTotal, sale.total);
  assert.equal(ledger.grossTender, sale.total);
  assert.equal(ledger.tenders.length, 1);
  assert.equal(ledger.tenders[0].type, "cash");
  assert.equal(ledger.tenders[0].amount, payment.amountApplied);
  assert.equal(ledger.shiftId, "reconcile-shift");
  assert.equal(ledger.terminalId, "reconcile-register");
  assert.equal(shift.cashSales, sale.total);
  assert.equal(shift.lastPosSaleId, result.orderId);
  assert.equal(result.changeDue, payment.changeDue);

  await env.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), `stores/${store}/finance/cashSessions/records/reconcile-shift`), { status: "closed" }, { merge: true });
  });
});
