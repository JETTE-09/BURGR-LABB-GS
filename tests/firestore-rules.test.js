import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails
} from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, runTransaction, serverTimestamp } from 'firebase/firestore';
import { settlePosSplitCheckPayment } from '../src/services/posSplitCheckPaymentTransactions.js';

const projectId = 'burgr-labb-gs';
const store = 'burgr-labb';
let env;

const permissions = Object.fromEntries(
  ['sales','kitchen','guests','inventory','purchasing','finance','workforce','admin']
  .map(module => [module, { read: false, write: false, manage: false, auditRead: false }])
);
permissions.sales = { read: true, write: true, manage: false, auditRead: false };
permissions.inventory = { read: true, write: true, manage: false, auditRead: false };

before(async () => {
  env = await initializeTestEnvironment({
    projectId,
    firestore: {
      host: '127.0.0.1',
      port: 8080,
      rules: fs.readFileSync('firestore.rules', 'utf8')
    }
  });

  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, `stores/${store}/members/owner`), {
      active: true, role: 'owner', permissions
    });
    await setDoc(doc(db, `stores/${store}/members/manager`), {
      active: true, role: 'manager', permissions
    });
    await setDoc(doc(db, `stores/${store}/members/inactive`), {
      active: false, role: 'manager', permissions
    });
    const cashierPermissions = structuredClone(permissions);
    cashierPermissions.inventory = { read: true, write: false, manage: false, auditRead: false };
    cashierPermissions.kitchen = { read: true, write: true, manage: false, auditRead: false };
    cashierPermissions.sales = { read: true, write: true, manage: false, auditRead: false };
    cashierPermissions.guests = { read: true, write: true, manage: false, auditRead: false };
    await setDoc(doc(db, `stores/${store}/members/cashier`), {
      active: true, role: 'cashier', permissions: cashierPermissions
    });
  });
});

after(async () => {
  await env?.cleanup();
});

test('owner can access owner-only settings', async () => {
  const db = env.authenticatedContext('owner').firestore();
  await assertSucceeds(setDoc(doc(db, `stores/${store}/settings/test`), { value: 1 }));
});

test('cashier with guest read permission can read loyalty settings but cannot change them', async () => {
  const managerDb = env.authenticatedContext('manager').firestore();
  const cashierDb = env.authenticatedContext('cashier').firestore();
  const settingsRef = doc(managerDb, `stores/${store}/loyalty/settings`);
  await setDoc(settingsRef, { enabled: true, spendPerPoint: 100 });
  await assertSucceeds(getDoc(doc(cashierDb, `stores/${store}/loyalty/settings`)));
  await assertFails(setDoc(doc(cashierDb, `stores/${store}/loyalty/settings`), {
    enabled: false, spendPerPoint: 1
  }));
});

test('manager cannot access owner-only settings', async () => {
  const db = env.authenticatedContext('manager').firestore();
  await assertFails(setDoc(doc(db, `stores/${store}/settings/test`), { value: 1 }));
});

test('manager with inventory permission can write inventory', async () => {
  const db = env.authenticatedContext('manager').firestore();
  await assertSucceeds(setDoc(doc(db, `stores/${store}/inventory/test`), { name: 'Test' }));
});

test('manager with sales permission can read and write sales', async () => {
  const db = env.authenticatedContext('manager').firestore();
  const ref = doc(db, `stores/${store}/sales/test`);
  await assertSucceeds(setDoc(ref, { status: 'new' }));
  await assertSucceeds(getDoc(ref));
});

test('inactive member cannot access sales', async () => {
  const db = env.authenticatedContext('inactive').firestore();
  await assertFails(getDoc(doc(db, `stores/${store}/sales/test`)));
});

test("active member can create paired attendance event and state", async () => {
  const db = env.authenticatedContext("manager").firestore();
  const ref = doc(db, `stores/${store}/workforce/attendance/records/manager-test`);
  const state = doc(db, `stores/${store}/workforce/attendanceState/records/manager`);
  await assertSucceeds(runTransaction(db, async tx => {
    tx.set(ref, { employeeUid: "manager", type: "clock_in" });
    tx.set(state, { employeeUid: "manager", status: "working", lastEventId: "manager-test", lastEventType: "clock_in" });
  }));
  await assertSucceeds(getDoc(ref));
  await assertSucceeds(getDoc(state));
  await assertFails(updateDoc(ref, { type: "clock_out" }));
  await assertFails(deleteDoc(ref));
});

test('member cannot read another employee attendance', async () => {
  const db = env.authenticatedContext('manager').firestore();
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), `stores/${store}/workforce/attendance/records/other-test`), {
      employeeUid: 'another-user', event: 'clock-in'
    });
  });
  await assertFails(getDoc(doc(db, `stores/${store}/workforce/attendance/records/other-test`)));
});


test('prep reservations read from Guest Experience records only with guest read permission', async () => {
  const managerDb = env.authenticatedContext('manager').firestore();
  const cashierDb = env.authenticatedContext('cashier').firestore();
  const reservation = doc(cashierDb, `stores/${store}/guests/reservations/records/prep-reservation-test`);
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), `stores/${store}/guests/reservations/records/prep-reservation-test`), {
      date: '2026-12-25', partySize: 8, status: 'booked'
    });
  });
  await assertSucceeds(getDoc(reservation));
  await assertFails(getDoc(doc(managerDb, `stores/${store}/guests/reservations/records/prep-reservation-test`)));
});

test('manager with inventory permission can create and read production batches', async () => {
  const db = env.authenticatedContext('manager').firestore();
  const ref = doc(db, `stores/${store}/prepBatches/test-batch`);
  await assertSucceeds(setDoc(ref, { name: 'Prepared patties', actualYield: 10 }));
  await assertSucceeds(getDoc(ref));
});

test('inactive member cannot create production batches', async () => {
  const db = env.authenticatedContext('inactive').firestore();
  await assertFails(setDoc(
    doc(db, `stores/${store}/prepBatches/blocked-batch`),
    { name: 'Blocked batch' }
  ));
});


test('manager can write waste records and inventory movements', async () => {
  const db = env.authenticatedContext('manager').firestore();
  await assertSucceeds(setDoc(
    doc(db, `stores/${store}/inventory/waste/records/test-waste`),
    { itemName: 'Test bun', quantity: 1 }
  ));
  await assertSucceeds(setDoc(
    doc(db, `stores/${store}/inventory/test-item/movements/test-movement`),
    { type: 'waste', quantityChange: -1 }
  ));
});

test('inactive member cannot write waste records or inventory movements', async () => {
  const db = env.authenticatedContext('inactive').firestore();
  await assertFails(setDoc(
    doc(db, `stores/${store}/inventory/waste/records/blocked-waste`),
    { itemName: 'Blocked', quantity: 1 }
  ));
  await assertFails(setDoc(
    doc(db, `stores/${store}/inventory/test-item/movements/blocked-movement`),
    { type: 'waste' }
  ));
});


test('cashier can read inventory but cannot manually edit stock or movements', async () => {
  const db = env.authenticatedContext('cashier').firestore();
  const item = doc(db, `stores/${store}/inventory/cashier-test-item`);
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), `stores/${store}/inventory/cashier-test-item`), {
      name: 'Test bun', stockOnHand: 5
    });
  });
  await assertSucceeds(getDoc(item));
  await assertFails(updateDoc(item, { stockOnHand: 4 }));
  await assertFails(setDoc(
    doc(db, `stores/${store}/inventory/cashier-test-item/movements/manual`),
    { type: 'waste', quantityChange: -1 }
  ));
});

test('cashier can complete an order with a linked stock deduction and movement', async () => {
  const db = env.authenticatedContext('cashier').firestore();
  const orderId = 'cashier-completion-test';
  const itemId = 'cashier-stock-test';
  const sales = doc(db, `stores/${store}/sales/${orderId}`);
  const kitchen = doc(db, `stores/${store}/kitchen/${orderId}`);
  const item = doc(db, `stores/${store}/inventory/${itemId}`);
  const movement = doc(db, `stores/${store}/inventory/${itemId}/movements/sale_${orderId}`);
  const createdAt = new Date('2026-12-25T00:00:00.000Z');
  const metadata = {
    createdAt, createdBy: 'cashier', updatedAt: createdAt, updatedBy: 'cashier',
    actorUid: 'cashier', schemaVersion: 1, storeId: store
  };

  await env.withSecurityRulesDisabled(async ctx => {
    const admin = ctx.firestore();
    const orderItems = [{ id: itemId, quantity: 1 }];
    await setDoc(doc(admin, `stores/${store}/sales/${orderId}`), {
      status: 'ready', items: orderItems, total: 50, ...metadata
    });
    await setDoc(doc(admin, `stores/${store}/kitchen/${orderId}`), {
      status: 'ready', items: orderItems, total: 50, ...metadata
    });
    await setDoc(doc(admin, `stores/${store}/inventory/${itemId}`), {
      name: 'Test bun', stockOnHand: 5, ...metadata
    });
  });

  await assertSucceeds(runTransaction(db, async tx => {
    await tx.get(sales);
    await tx.get(kitchen);
    await tx.get(item);
    const now = serverTimestamp();
    tx.update(sales, {
      status: 'completed', completedBy: 'cashier',
      completedAt: now, updatedAt: now, updatedBy: 'cashier', actorUid: 'cashier'
    });
    tx.update(kitchen, {
      status: 'completed', completedBy: 'cashier',
      completedAt: now, updatedAt: now, updatedBy: 'cashier', actorUid: 'cashier'
    });
    tx.update(item, {
      stockOnHand: 4, updatedAt: now, updatedBy: 'cashier',
      lastSaleOrderId: orderId,
      lastSaleMovementId: `sale_${orderId}`
    });
    tx.set(movement, {
      type: 'sale', quantityBefore: 5, quantityChange: -1,
      quantityAfter: 4, salesOrderId: orderId, productId: itemId,
      actorUid: 'cashier', createdAt: now
    });
  }));
});

test('audit log entries are append-only and actor identity cannot be spoofed', async () => {
  const db = env.authenticatedContext('owner').firestore();
  const ref = doc(db, `stores/${store}/auditLogs/owner-audit-test`);
  await assertSucceeds(setDoc(ref, {
    action: 'test_event', entityType: 'test', entityId: 'one',
    summary: 'Owner audit test', actorUid: 'owner', createdAt: new Date()
  }));
  await assertFails(updateDoc(ref, { summary: 'tampered' }));
  await assertFails(deleteDoc(ref));
  const managerDb = env.authenticatedContext('manager').firestore();
  await assertFails(setDoc(doc(managerDb, `stores/${store}/auditLogs/spoofed`), {
    action: 'spoof', actorUid: 'owner'
  }));
});

test('inactive members cannot append audit events', async () => {
  const db = env.authenticatedContext('inactive').firestore();
  await assertFails(setDoc(doc(db, `stores/${store}/auditLogs/inactive-audit-test`), {
    action: 'blocked', actorUid: 'inactive'
  }));
});


test('Firestore operational records persist across a recreated authenticated session', async () => {
  const firstSession = env.authenticatedContext('manager').firestore();
  const path = `stores/${store}/sales/session-persistence-test`;
  const original = doc(firstSession, path);
  await assertSucceeds(setDoc(original, {
    orderNumber: 'BL-PERSIST-TEST', status: 'new', total: 50,
    createdBy: 'manager', createdAt: new Date()
  }));

  // A fresh authenticated Firestore context simulates logout/re-authentication
  // and a page reload while reading the same server-side record.
  const restoredSession = env.authenticatedContext('manager').firestore();
  const restored = await assertSucceeds(getDoc(doc(restoredSession, path)));
  assert.equal(restored.exists(), true);
  assert.equal(restored.data().orderNumber, 'BL-PERSIST-TEST');
  assert.equal(restored.data().total, 50);
});


test("POS split-check plans and check records are append-only and require an unpaid POS order", async () => {
  const db = env.authenticatedContext("manager").firestore();
  const orderId = "split-check-rules-test";
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), `stores/${store}/sales/${orderId}`), {
      sourceModule: "pos", storeId: store, paymentStatus: "unpaid",
      paidAmount: 0, total: 150, createdBy: "manager"
    });
  });

  const planRef = doc(db, `stores/${store}/sales/${orderId}/splitCheckPlans/current`);
  const checkA = doc(db, `stores/${store}/sales/${orderId}/splitChecks/A`);
  const checkB = doc(db, `stores/${store}/sales/${orderId}/splitChecks/B`);
  await assertSucceeds(runTransaction(db, async tx => {
    const now = serverTimestamp();
    tx.set(planRef, {
      planId: "current", orderId, actorUid: "manager", sourceModule: "pos",
      status: "active", checkIds: ["A", "B"], total: 150,
      createdAt: now, createdBy: "manager"
    });
    for (const [ref, checkId, total] of [[checkA, "A", 100], [checkB, "B", 50]]) {
      tx.set(ref, {
        checkId, orderId, actorUid: "manager", sourceModule: "pos",
        paymentStatus: "unpaid", paidAmount: 0, balanceDue: total,
        total, allocations: [{ lineId: checkId, quantity: 1 }],
        createdAt: now, createdBy: "manager"
      });
    }
  }));
  await assertFails(updateDoc(checkA, { total: 1 }));
  await assertFails(deleteDoc(checkB));
  await assertFails(updateDoc(planRef, { status: "cancelled" }));
});


test("POS split-check settlement atomically updates checks, sale totals and append-only payment", async () => {
  const db = env.authenticatedContext("manager").firestore();
  const orderId = "split-settlement-rules-test";
  const saleRef = doc(db, `stores/${store}/sales/${orderId}`);
  const planRef = doc(db, `stores/${store}/sales/${orderId}/splitCheckPlans/current`);
  const checkA = doc(db, `stores/${store}/sales/${orderId}/splitChecks/A`);
  const checkB = doc(db, `stores/${store}/sales/${orderId}/splitChecks/B`);
  const paymentRef = doc(db, `stores/${store}/sales/${orderId}/payments/payment-0001`);

  await env.withSecurityRulesDisabled(async ctx => {
    const admin = ctx.firestore();
    await setDoc(doc(admin, `stores/${store}/sales/${orderId}`), {
      sourceModule: "pos", storeId: store, total: 150, paidAmount: 0,
      balanceDue: 150, paymentStatus: "unpaid", createdBy: "cashier",
      actorUid: "cashier"
    });
    await setDoc(doc(admin, `stores/${store}/sales/${orderId}/splitCheckPlans/current`), {
      orderId, status: "active", checkIds: ["A", "B"]
    });
    await setDoc(doc(admin, `stores/${store}/sales/${orderId}/splitChecks/A`), {
      checkId: "A", orderId, total: 100, paidAmount: 0, balanceDue: 100,
      paymentStatus: "unpaid", actorUid: "manager"
    });
    await setDoc(doc(admin, `stores/${store}/sales/${orderId}/splitChecks/B`), {
      checkId: "B", orderId, total: 50, paidAmount: 0, balanceDue: 50,
      paymentStatus: "unpaid", actorUid: "manager"
    });
  });

  await assertSucceeds(runTransaction(db, async tx => {
    await tx.get(saleRef);
    await tx.get(checkA);
    await tx.get(checkB);
    const now = serverTimestamp();
    tx.set(paymentRef, {
      paymentId: "payment-0001", salesOrderId: orderId, actorUid: "manager",
      sourceModule: "pos", settlementType: "split_check", status: "captured",
      type: "gcash", referenceNumber: "GC-RULE-0001",
      amountTendered: 70, amountApplied: 70, changeDue: 0,
      checkIds: ["A", "B"], checkAllocations: { A: 50, B: 20 },
      createdAt: now, createdBy: "manager", updatedAt: now, updatedBy: "manager"
    });
    tx.update(checkA, {
      paidAmount: 50, balanceDue: 50, paymentStatus: "partially_paid",
      lastPaymentId: "payment-0001", updatedAt: now, updatedBy: "manager", actorUid: "manager"
    });
    tx.update(checkB, {
      paidAmount: 20, balanceDue: 30, paymentStatus: "partially_paid",
      lastPaymentId: "payment-0001", updatedAt: now, updatedBy: "manager", actorUid: "manager"
    });
    tx.update(saleRef, {
      paidAmount: 70, balanceDue: 80, paymentStatus: "partially_paid",
      paymentMethod: "cash", lastPaymentId: "payment-0001",
      updatedAt: now, updatedBy: "manager", actorUid: "manager"
    });
  }));

  await assertSucceeds(getDoc(paymentRef));
  await assertSucceeds(getDoc(checkA));
  await assertSucceeds(getDoc(checkB));
  await assertFails(updateDoc(paymentRef, { amountApplied: 1 }));
  await assertFails(deleteDoc(paymentRef));
  await assertFails(updateDoc(checkA, { paidAmount: 100 }));
});

test("split-check settlement service applies one tender across checks and rejects duplicate retries", async () => {
  const db = env.authenticatedContext("manager").firestore();
  const orderId = "split-settlement-service-test";
  await env.withSecurityRulesDisabled(async ctx => {
    const admin = ctx.firestore();
    await setDoc(doc(admin, `stores/${store}/sales/${orderId}`), {
      sourceModule: "pos", storeId: store, orderNumber: "BL-SPLIT-SVC",
      items: [{ id: "classic-burger", productId: "classic-burger", name: "Classic Burger",
        quantity: 2, price: 50, basePrice: 50, lineTotal: 100, recipe: [] }],
      subtotal: 100, discountAmount: 0,
      total: 100, paidAmount: 0, balanceDue: 100, paymentStatus: "unpaid",
      lastPaymentId: null, createdBy: "manager", actorUid: "manager"
    });
    await setDoc(doc(admin, `stores/${store}/sales/${orderId}/splitCheckPlans/current`), {
      orderId, status: "active", checkIds: ["A", "B"]
    });
    await setDoc(doc(admin, `stores/${store}/sales/${orderId}/splitChecks/A`), {
      checkId: "A", orderId, total: 60, paidAmount: 0, balanceDue: 60,
      paymentStatus: "unpaid", actorUid: "manager"
    });
    await setDoc(doc(admin, `stores/${store}/sales/${orderId}/splitChecks/B`), {
      checkId: "B", orderId, total: 40, paidAmount: 0, balanceDue: 40,
      paymentStatus: "unpaid", actorUid: "manager"
    });
    await setDoc(doc(admin, `stores/${store}/finance/cashSessions/records/shift-split-service`), {
      status: "open", cashierUid: "manager", terminalId: "terminal-split",
      cashSales: 0, businessDate: "2026-12-27"
    });
  });

  const result = await settlePosSplitCheckPayment({
    db, store, actorUid: "manager", orderId, paymentId: "svc-payment-001",
    shiftId: "shift-split-service", terminalId: "terminal-split",
    allocations: [
      { checkId: "A", amountApplied: 30 },
      { checkId: "B", amountApplied: 20 }
    ],
    payment: { type: "cash", amountTendered: 60 }
  });
  assert.equal(result.amountApplied, 50);
  assert.equal(result.changeDue, 10);
  assert.equal(result.paidAmount, 50);
  assert.equal(result.balanceDue, 50);
  assert.equal(result.paymentStatus, "partially_paid");

  const restoredSale = await getDoc(doc(db, `stores/${store}/sales/${orderId}`));
  const restoredA = await getDoc(doc(db, `stores/${store}/sales/${orderId}/splitChecks/A`));
  const restoredB = await getDoc(doc(db, `stores/${store}/sales/${orderId}/splitChecks/B`));
  assert.equal(restoredSale.data().paidAmount, 50);
  assert.equal(restoredA.data().balanceDue, 30);
  assert.equal(restoredB.data().balanceDue, 20);
  const shift = await getDoc(doc(db, `stores/${store}/finance/cashSessions/records/shift-split-service`));
  assert.equal(shift.data().cashSales, 50);
  assert.equal(shift.data().lastPosPaymentId, "svc-payment-001");
  assert.equal(shift.data().lastPosPaymentOrderId, orderId);
  await env.withSecurityRulesDisabled(async ctx => {
    const admin = ctx.firestore();
    const movement = (await getDoc(doc(admin,
      `stores/${store}/finance/cashMovements/records/pos_tender_shift-split-service_svc-payment-001`))).data();
    assert.equal(movement.paymentId, "svc-payment-001");
    assert.equal(movement.orderId, orderId);
    assert.equal(movement.amountApplied, 50);
    assert.equal(movement.cashTendered, 60);
    assert.equal(movement.changeDue, 10);
  });
  const finalPayment = await settlePosSplitCheckPayment({
    db, store, actorUid: "manager", orderId, paymentId: "svc-payment-002",
    allocations: [
      { checkId: "A", amountApplied: 30 },
      { checkId: "B", amountApplied: 20 }
    ],
    payment: { type: "gcash", amountTendered: 50, referenceNumber: "GC-FINAL-0002" }
  });
  assert.equal(finalPayment.paymentStatus, "paid");
  assert.equal(finalPayment.ledgerPosted, true);
  await env.withSecurityRulesDisabled(async ctx => {
    const admin = ctx.firestore();
    const posted = (await getDoc(doc(admin, `stores/${store}/finance/salesLedger/records/${orderId}`))).data();
    assert.equal(posted.tenderTotal, 100);
    assert.equal(posted.tenders.length, 2);
    assert.equal(posted.tenders[0].amount, 50);
    assert.equal(posted.tenders[1].amount, 50);
  });

  await assert.rejects(() => settlePosSplitCheckPayment({
    db, store, actorUid: "manager", orderId, paymentId: "svc-payment-001",
    allocations: [{ checkId: "A", amountApplied: 10 }],
    payment: { type: "cash", amountTendered: 10 },
    shiftId: "shift-split-service", terminalId: "terminal-split"
  }), /already been used/);
  const afterRetry = await getDoc(doc(db, `stores/${store}/sales/${orderId}`));
  assert.equal(afterRetry.data().paidAmount, 100);
  assert.equal(afterRetry.data().balanceDue, 0);
  assert.equal(afterRetry.data().paymentStatus, "paid");
});
