import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails
} from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, runTransaction } from 'firebase/firestore';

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

  await env.withSecurityRulesDisabled(async ctx => {
    const admin = ctx.firestore();
    const orderItems = [{ id: itemId, quantity: 1 }];
    await setDoc(doc(admin, `stores/${store}/sales/${orderId}`), {
      status: 'ready', createdBy: 'cashier',
      items: orderItems, total: 50
    });
    await setDoc(doc(admin, `stores/${store}/kitchen/${orderId}`), {
      status: 'ready', createdBy: 'cashier',
      items: orderItems, total: 50
    });
    await setDoc(doc(admin, `stores/${store}/inventory/${itemId}`), {
      name: 'Test bun', stockOnHand: 5
    });
  });

  await assertSucceeds(runTransaction(db, async tx => {
    await tx.get(sales);
    await tx.get(kitchen);
    await tx.get(item);
    const now = new Date();
    tx.update(sales, {
      status: 'completed', completedBy: 'cashier',
      completedAt: now, updatedAt: now
    });
    tx.update(kitchen, {
      status: 'completed', completedBy: 'cashier',
      completedAt: now, updatedAt: now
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

test('verified customer can create and read only their own website access record', async () => {
  const customerDb = env.authenticatedContext('customer-uid', {
    email: 'customer@example.com',
    email_verified: true
  }).firestore();
  const own = doc(customerDb, `stores/${store}/websiteAccess/customer-uid`);
  await assertSucceeds(setDoc(own, {
    accountType: 'customer',
    status: 'active',
    displayName: 'Customer',
    email: 'customer@example.com',
    createdAt: new Date()
  }));
  await assertSucceeds(getDoc(own));
  await assertFails(getDoc(doc(customerDb, `stores/${store}/websiteAccess/another-customer`)));
  await assertFails(updateDoc(own, { status: 'suspended' }));
  await assertFails(deleteDoc(own));
});

test('unverified customer cannot create website access or claim an employee identity', async () => {
  const unverifiedDb = env.authenticatedContext('unverified-customer', {
    email: 'unverified@example.com',
    email_verified: false
  }).firestore();
  await assertFails(setDoc(doc(unverifiedDb, `stores/${store}/websiteAccess/unverified-customer`), {
    accountType: 'customer',
    status: 'active',
    displayName: 'Unverified',
    email: 'unverified@example.com',
    createdAt: new Date()
  }));
  const verifiedDb = env.authenticatedContext('self-promoted-employee', {
    email: 'employee@example.com',
    email_verified: true
  }).firestore();
  await assertFails(setDoc(doc(verifiedDb, `stores/${store}/websiteAccess/self-promoted-employee`), {
    accountType: 'employee',
    status: 'active',
    displayName: 'Employee',
    email: 'employee@example.com',
    createdAt: new Date()
  }));
});

test('customer CRM links are owner-managed and private to the linked customer', async () => {
  const ownerDb = env.authenticatedContext('owner').firestore();
  const customerDb = env.authenticatedContext('customer-uid', {
    email: 'customer@example.com',
    email_verified: true
  }).firestore();
  const otherDb = env.authenticatedContext('other-customer', {
    email: 'other@example.com',
    email_verified: true
  }).firestore();
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), `stores/${store}/websiteAccess/customer-uid`), {
      accountType: 'customer', status: 'active'
    });
  });
  const link = doc(ownerDb, `stores/${store}/websiteCustomerLinks/customer-uid`);
  await assertSucceeds(setDoc(link, {
    uid: 'customer-uid',
    guestId: 'crm-customer-123',
    status: 'linked',
    updatedBy: 'owner'
  }));
  await assertSucceeds(getDoc(doc(customerDb, `stores/${store}/websiteCustomerLinks/customer-uid`)));
  await assertFails(getDoc(doc(otherDb, `stores/${store}/websiteCustomerLinks/customer-uid`)));
  await assertFails(setDoc(doc(customerDb, `stores/${store}/websiteCustomerLinks/other-customer`), {
    uid: 'other-customer', guestId: 'crm-customer-123', status: 'linked', updatedBy: 'other-customer'
  }));
});

test('active employee can create a customer identity that survives employee deactivation', async () => {
  const employeeDb = env.authenticatedContext('manager', {
    email: 'manager@example.com',
    email_verified: false
  }).firestore();
  const own = doc(employeeDb, `stores/${store}/websiteAccess/manager`);
  await assertSucceeds(setDoc(own, {
    accountType: 'customer',
    status: 'active',
    displayName: 'Employee',
    email: 'manager@example.com',
    createdAt: new Date()
  }));
  await assertSucceeds(getDoc(own));

  await env.withSecurityRulesDisabled(async ctx => {
    await updateDoc(doc(ctx.firestore(), `stores/${store}/members/manager`), {
      active: false
    });
  });
  await assertSucceeds(getDoc(own));

  const inactiveDb = env.authenticatedContext('inactive', {
    email: 'inactive-employee@example.com',
    email_verified: true
  }).firestore();
  await assertFails(setDoc(doc(inactiveDb, `stores/${store}/websiteAccess/inactive`), {
    accountType: 'customer',
    status: 'active',
    displayName: 'Former Employee',
    email: 'inactive-employee@example.com',
    createdAt: new Date()
  }));
});

test('identity owner can read their own suspended website access record without active employee access', async () => {
  const employeeDb = env.authenticatedContext('manager', {
    email: 'manager@example.com',
    email_verified: false
  }).firestore();
  const own = doc(employeeDb, `stores/${store}/websiteAccess/manager`);
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), `stores/${store}/websiteAccess/manager`), {
      accountType: 'customer',
      status: 'suspended',
      email: 'manager@example.com'
    });
    await updateDoc(doc(ctx.firestore(), `stores/${store}/members/manager`), {
      active: false
    });
  });
  await assertSucceeds(getDoc(own));
  const other = env.authenticatedContext('other-uid', {
    email: 'other@example.com',
    email_verified: true
  }).firestore();
  await assertFails(getDoc(doc(other, `stores/${store}/websiteAccess/manager`)));
});

test('owner can suspend customer website access but the customer cannot change its status', async () => {
  const ownerDb = env.authenticatedContext('owner').firestore();
  const customerDb = env.authenticatedContext('customer-uid', {
    email: 'customer@example.com',
    email_verified: true
  }).firestore();
  const ref = doc(ownerDb, `stores/${store}/websiteAccess/customer-uid`);
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), `stores/${store}/websiteAccess/customer-uid`), {
      accountType: 'customer', status: 'active', email: 'customer@example.com'
    });
  });
  await assertSucceeds(getDoc(ref));
  await assertFails(updateDoc(doc(customerDb, `stores/${store}/websiteAccess/customer-uid`), {
    status: 'suspended', updatedBy: 'customer-uid'
  }));
  await assertSucceeds(updateDoc(ref, {
    status: 'suspended', updatedBy: 'owner', updatedAt: new Date()
  }));
});

test('website CRM reverse index is owner-only and validates unique link fields', async () => {
  const ownerDb = env.authenticatedContext('owner').firestore();
  const managerDb = env.authenticatedContext('manager').firestore();
  const customerDb = env.authenticatedContext('customer-uid', {
    email: 'customer@example.com',
    email_verified: true
  }).firestore();
  const ref = doc(ownerDb, `stores/${store}/websiteCustomerLinksByGuest/crm-123`);
  await assertSucceeds(setDoc(ref, {
    uid: 'customer-uid',
    guestId: 'crm-123',
    status: 'linked',
    updatedBy: 'owner'
  }));
  await assertFails(getDoc(doc(managerDb, `stores/${store}/websiteCustomerLinksByGuest/crm-123`)));
  await assertFails(getDoc(doc(customerDb, `stores/${store}/websiteCustomerLinksByGuest/crm-123`)));
  await assertFails(setDoc(doc(customerDb, `stores/${store}/websiteCustomerLinksByGuest/crm-456`), {
    uid: 'customer-uid', guestId: 'crm-456', status: 'linked', updatedBy: 'customer-uid'
  }));
});
