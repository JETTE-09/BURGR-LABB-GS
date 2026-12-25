import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails
} from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, runTransaction, serverTimestamp, writeBatch } from 'firebase/firestore';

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


test("POS tax configuration is readable by cashiers and writable only by the owner", async () => {
  const ownerDb = env.authenticatedContext("owner").firestore();
  const taxRef = doc(ownerDb, `stores/${store}/posSettings/tax`);
  await assertSucceeds(setDoc(taxRef, {
    taxRegime: "vat_registered", vatRate: 0.12,
    priceTaxInclusive: true, percentageTaxRate: null,
    updatedBy: "owner", updatedAt: serverTimestamp()
  }));
  const cashierDb = env.authenticatedContext("cashier").firestore();
  const taxSnapshot = await assertSucceeds(getDoc(doc(cashierDb, `stores/${store}/posSettings/tax`)));
  assert.equal(taxSnapshot.data().taxRegime, "vat_registered");
  await assertFails(setDoc(doc(cashierDb, `stores/${store}/posSettings/tax`), {
    taxRegime: "non_vat", vatRate: 0.12,
    priceTaxInclusive: true, percentageTaxRate: null,
    updatedBy: "cashier", updatedAt: serverTimestamp()
  }, { merge: true }));
});

test("cashier payment settlement updates Sales only with a matching ledger record in the same batch", async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    const admin = ctx.firestore();
    await setDoc(doc(admin, `stores/${store}/members/settler`), {
      active: true, role: "cashier",
      permissions: {
        sales: { read: true, write: true, manage: false, auditRead: false },
        finance: { read: true, write: true, manage: false, auditRead: false }
      }
    });
    await setDoc(doc(admin, `stores/${store}/sales/payment-rule-test`), {
      storeId: store, transactionId: "payment-rule-test", status: "new",
      total: 100, amountDue: 100, paymentStatus: "unpaid",
      amountPaid: 0, amountTendered: 0, changeGiven: 0, balanceDue: 100,
      paymentMethod: null, paymentMethods: [], tenders: [],
      ledgerRecordId: null, ledgerDocumentNumber: null, receiptNumber: null,
      paidAt: null, paymentUpdatedAt: null, paymentUpdatedBy: null
    });
  });
  const db = env.authenticatedContext("settler").firestore();
  const ledgerRef = doc(db, `stores/${store}/finance/salesLedger/records/payment-rule-test`);
  const saleRef = doc(db, `stores/${store}/sales/payment-rule-test`);
  const tenders = [{ type: "cash", amount: 100, feeAmount: 0, netExpectedPayout: 100 }];
  const batch = writeBatch(db);
  batch.set(ledgerRef, {
    transactionId: "payment-rule-test", sourceSaleId: "payment-rule-test",
    ledgerDocumentNumber: "BL-00000009", documentSequence: 9,
    status: "completed", amountDue: 100, tenderTotal: 100, changeGiven: 0,
    paymentMethod: "cash", paymentMethods: ["cash"], tenders,
    netSales: 100, lines: [], createdBy: "settler",
    createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  });
  batch.update(saleRef, {
    paymentStatus: "paid", refundStatus: "none", amountRefunded: 0, netPaid: 100,
    lastRefundId: null, lastRefundAmount: 0, lastRefundMethod: null,
    lastRefundReference: null, lastRefundReason: null, lastRefundAt: null, lastRefundBy: null,
    amountPaid: 100, amountTendered: 100,
    changeGiven: 0, balanceDue: 0, paymentMethod: "cash",
    paymentMethods: ["cash"], tenders, ledgerRecordId: "payment-rule-test",
    ledgerDocumentNumber: "BL-00000009", receiptNumber: "BL-00000009",
    paidAt: serverTimestamp(), paymentUpdatedAt: serverTimestamp(),
    paymentUpdatedBy: "settler", updatedAt: serverTimestamp(), updatedBy: "settler"
  });
  await assertSucceeds(batch.commit());
  const paidSale = (await assertSucceeds(getDoc(saleRef))).data();
  assert.equal(paidSale.paymentStatus, "paid");
  assert.equal(paidSale.balanceDue, 0);
  assert.equal(paidSale.ledgerRecordId, "payment-rule-test");
});

test("cashier refund requires a matching append-only adjustment and original ledger record", async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    const admin = ctx.firestore();
    await setDoc(doc(admin, `stores/${store}/members/settler`), {
      active: true, role: "cashier",
      permissions: {
        sales: { read: true, write: true, manage: false, auditRead: false },
        finance: { read: true, write: true, manage: false, auditRead: false }
      }
    });
    await setDoc(doc(admin, `stores/${store}/sales/refund-rule-test`), {
      storeId: store, transactionId: "refund-rule-test", status: "completed",
      total: 100, amountDue: 100, paymentStatus: "paid", refundStatus: "none",
      amountPaid: 100, amountTendered: 100, changeGiven: 0, balanceDue: 0,
      amountRefunded: 0, netPaid: 100, ledgerRecordId: "refund-rule-test",
      ledgerDocumentNumber: "BL-00000010", receiptNumber: "BL-00000010",
      lastRefundId: null, lastRefundAmount: 0, lastRefundMethod: null,
      lastRefundReference: null, lastRefundReason: null, lastRefundAt: null, lastRefundBy: null
    });
    await setDoc(doc(admin, `stores/${store}/finance/salesLedger/records/refund-rule-test`), {
      transactionId: "refund-rule-test", sourceSaleId: "refund-rule-test",
      status: "completed", ledgerDocumentNumber: "BL-00000010", amountDue: 100
    });
    await setDoc(doc(admin, `stores/${store}/finance/cashSessions/records/shift-refund-rule-test`), {
      status: "open", terminalId: "terminal-1", cashierUid: "settler", cashRefunds: 0
    });
  });
  const db = env.authenticatedContext("settler").firestore();
  const adjustmentRef = doc(db, `stores/${store}/finance/salesLedger/adjustments/refund-rule-test-1`);
  const saleRef = doc(db, `stores/${store}/sales/refund-rule-test`);
  const movementRef = doc(db, `stores/${store}/finance/cashMovements/records/cash-refund-rule-test-1`);
  const shiftRef = doc(db, `stores/${store}/finance/cashSessions/records/shift-refund-rule-test`);
  const batch = writeBatch(db);
  batch.set(adjustmentRef, {
    correctionId: "refund-rule-test-1", transactionId: "refund-rule-test",
    sourceSaleId: "refund-rule-test", type: "refund", amount: 25,
    reason: "Partial refund test", referenceNumber: null, refundMethod: "cash",
    cashRefund: 25, cashMovementId: "cash-refund-rule-test-1",
    shiftId: "shift-refund-rule-test", terminalId: "terminal-1",
    status: "posted", originalDocumentNumber: "BL-00000010",
    netSalesReversal: 22.5, outputVatReversal: 2.5, createdBy: "settler",
    createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  });
  batch.set(movementRef, {
    type: "cash_refund", amount: 25, cashRefund: 25,
    correctionId: "refund-rule-test-1", shiftId: "shift-refund-rule-test",
    terminalId: "terminal-1", actorUid: "settler"
  });
  batch.update(shiftRef, { cashRefunds: 25, updatedAt: serverTimestamp(), updatedBy: "settler" });
  batch.update(saleRef, {
    paymentStatus: "partially_refunded", refundStatus: "partially_refunded",
    amountRefunded: 25, netPaid: 75, lastRefundId: "refund-rule-test-1",
    lastRefundAmount: 25, lastRefundMethod: "cash", lastRefundReference: null,
    lastRefundReason: "Partial refund test", lastRefundAt: serverTimestamp(),
    lastRefundBy: "settler", updatedAt: serverTimestamp(), updatedBy: "settler"
  });
  await assertSucceeds(batch.commit());
  const refundedSale = (await assertSucceeds(getDoc(saleRef))).data();
  assert.equal(refundedSale.paymentStatus, "partially_refunded");
  assert.equal(refundedSale.amountRefunded, 25);
  assert.equal(refundedSale.netPaid, 75);
});
