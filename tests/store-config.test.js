import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { STORE_ID, STORE_ROOT, storePath, assertStoreId } from "../src/config/store.js";

function sourceFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(js|jsx)$/.test(entry.name) ? [path] : [];
  });
}

test("the canonical store identity and Firestore root stay aligned", () => {
  assert.equal(STORE_ID, "burgr-labb");
  assert.deepEqual(STORE_ROOT, ["stores", STORE_ID]);
  assert.deepEqual(storePath("sales", "order-1"), ["stores", STORE_ID, "sales", "order-1"]);
  assert.equal(Object.isFrozen(STORE_ROOT), true);
  assert.equal(assertStoreId(STORE_ID), STORE_ID);
  assert.throws(() => assertStoreId("another-store"), /Invalid BURGR LABB store identity/);
});

test("application source uses the canonical store identity", () => {
  const sourceRoot = join(process.cwd(), "src");
  const files = sourceFiles(sourceRoot);
  assert.ok(files.length > 0, "The source scan must inspect application JavaScript files.");

  const violations = files.filter((path) =>
    relative(sourceRoot, path).split(sep).join("/") !== "config/store.js"
    && /["']burgr-labb["']/.test(readFileSync(path, "utf8"))
  );

  assert.deepEqual(
    violations.map((path) => relative(process.cwd(), path)),
    [],
    "Use STORE_ID / STORE_ROOT from src/config/store.js instead of hardcoding the store identifier."
  );
});

test("Firebase app and Firestore are initialized in one shared module", () => {
  const files = sourceFiles(join(process.cwd(), "src"));
  const initializers = files.flatMap((path) => {
    const source = readFileSync(path, "utf8");
    return [...source.matchAll(/\binitializeApp\s*\(/g)].map(() => relative(process.cwd(), path));
  });
  const firestoreInitializers = files.flatMap((path) => {
    const source = readFileSync(path, "utf8");
    return [...source.matchAll(/\bgetFirestore\s*\(/g)].map(() => relative(process.cwd(), path));
  });

  assert.deepEqual(initializers, ["src/firebase.js"], "All modules must share the single Firebase app instance.");
  assert.deepEqual(firestoreInitializers, ["src/firebase.js"], "All modules must share the single Firestore instance.");
});

import { branchIdFor, normalizeBranchLabel, resolveBranchIdentity } from "../src/config/branch.js";

test("branch identity is normalized consistently while preserving explicit IDs", () => {
  assert.equal(normalizeBranchLabel("  Main   Branch  "), "Main Branch");
  assert.equal(branchIdFor("Main Branch"), "main-branch");
  assert.deepEqual(resolveBranchIdentity({ branchName: " Main Branch " }), {
    branchId: "main-branch",
    branchName: "Main Branch"
  });
  assert.deepEqual(resolveBranchIdentity({ branchId: "branch-001", branchName: "Renamed Main" }), {
    branchId: "branch-001",
    branchName: "Renamed Main"
  });
  assert.equal(resolveBranchIdentity({ branchName: "" }), null);
});

import {
  ORDER_STATUSES, ORDER_TRANSITIONS, ATTENDANCE_STATUS_BY_EVENT,
  ATTENDANCE_TRANSITIONS, PAYROLL_TRANSITIONS,
  RECEIVABLE_PURCHASE_ORDER_STATUSES, BLOCKED_SUPPLIER_BILL_PAYMENT_STATUSES,
  CASH_SHIFT_TRANSITIONS, RESERVATION_STATUSES, RESERVATION_ACTIVE_STATUSES,
  RESERVATION_TRANSITIONS, SUPPLIER_BILL_STATUSES, SUPPLIER_BILL_TRANSITIONS,
  ACCOUNTING_JOURNAL_STATUSES, ACCOUNTING_JOURNAL_TRANSITIONS
} from "../src/config/transactionLifecycle.js";

test("domain lifecycle contracts preserve valid transitions and terminal states", () => {
  assert.deepEqual(ORDER_STATUSES, ["new", "preparing", "ready", "completed", "cancelled", "rejected"]);
  assert.deepEqual(ORDER_TRANSITIONS.new, ["preparing", "cancelled", "rejected"]);
  assert.deepEqual(ORDER_TRANSITIONS.ready, ["completed", "cancelled", "preparing"]);
  assert.deepEqual(ORDER_TRANSITIONS.completed, []);
  assert.deepEqual(ORDER_TRANSITIONS.cancelled, []);
  assert.deepEqual(ORDER_TRANSITIONS.rejected, []);
  assert.equal(ATTENDANCE_STATUS_BY_EVENT.clock_in, "working");
  assert.deepEqual(ATTENDANCE_TRANSITIONS.working, ["break_start", "clock_out"]);
  assert.deepEqual(PAYROLL_TRANSITIONS.Approved, ["Review Exceptions", "Paid"]);
  assert.deepEqual(RECEIVABLE_PURCHASE_ORDER_STATUSES, ["sent", "ordered", "partially_received"]);
  assert.deepEqual(BLOCKED_SUPPLIER_BILL_PAYMENT_STATUSES, ["disputed", "pending_approval", "draft"]);
  assert.deepEqual(CASH_SHIFT_TRANSITIONS.open, ["closed"]);
  assert.deepEqual(CASH_SHIFT_TRANSITIONS.closed, []);
  assert.deepEqual(RESERVATION_STATUSES, ["pending", "booked", "arrived", "seated", "completed", "cancelled", "no_show"]);
  assert.deepEqual(RESERVATION_ACTIVE_STATUSES, ["pending", "booked", "arrived", "seated"]);
  assert.deepEqual(RESERVATION_TRANSITIONS.pending, ["booked", "cancelled", "no_show"]);
  assert.deepEqual(RESERVATION_TRANSITIONS.booked, ["arrived", "seated", "cancelled", "no_show"]);
  assert.deepEqual(RESERVATION_TRANSITIONS.completed, []);
  assert.deepEqual(SUPPLIER_BILL_STATUSES, ["draft", "pending_approval", "unpaid", "partially_paid", "scheduled", "paid", "disputed"]);
  assert.deepEqual(SUPPLIER_BILL_TRANSITIONS.unpaid, ["partially_paid", "paid", "disputed", "scheduled"]);
  assert.deepEqual(SUPPLIER_BILL_TRANSITIONS.partially_paid, ["partially_paid", "paid", "disputed"]);
  assert.deepEqual(SUPPLIER_BILL_TRANSITIONS.paid, []);
  assert.deepEqual(ACCOUNTING_JOURNAL_STATUSES, ["draft", "posted"]);
  assert.deepEqual(ACCOUNTING_JOURNAL_TRANSITIONS.draft, ["posted"]);
  assert.deepEqual(ACCOUNTING_JOURNAL_TRANSITIONS.posted, []);
});

test("Firestore-consuming modules share the configured Firebase database", () => {
  const moduleRoot = join(process.cwd(), "src", "modules");
  const modules = sourceFiles(moduleRoot);
  const firestoreConsumers = modules.filter((path) =>
    readFileSync(path, "utf8").includes('from "firebase/firestore"')
  );
  assert.ok(firestoreConsumers.length > 0, "The module scan must inspect Firestore consumers.");

  const disconnected = firestoreConsumers.filter((path) =>
    !/from ["']\.\.\/firebase["']/.test(readFileSync(path, "utf8"))
  );
  assert.deepEqual(
    disconnected.map((path) => relative(process.cwd(), path)),
    [],
    "Firestore-consuming modules must import the shared db instance from src/firebase.js."
  );

  const projectConfig = JSON.parse(readFileSync(join(process.cwd(), ".firebaserc"), "utf8"));
  assert.equal(projectConfig.projects?.default, "burgr-labb-gs");
  const firebaseSource = readFileSync(join(process.cwd(), "src", "firebase.js"), "utf8");
  assert.match(firebaseSource, /development["']\s*\?\s*"burgr-labb-gs"/);
});

import { ENTITY_ID_FIELDS, resolveEntityId, entityIdentity } from "../src/config/recordIdentity.js";

test("customer, employee, product, supplier and transaction IDs use canonical fields", () => {
  assert.deepEqual(ENTITY_ID_FIELDS, {
    customer: "customerId",
    employee: "employeeUid",
    product: "productId",
    supplier: "supplierId",
    transaction: "transactionId"
  });
  assert.equal(resolveEntityId("customer", { guestId: "guest-1" }), "guest-1");
  assert.equal(resolveEntityId("employee", { uid: "employee-1" }), "employee-1");
  assert.equal(resolveEntityId("product", { id: "sku-1" }), "sku-1");
  assert.equal(resolveEntityId("supplier", { id: "supplier-1" }), "supplier-1");
  assert.equal(resolveEntityId("transaction", { orderId: "order-1" }), "order-1");
  assert.deepEqual(entityIdentity("customer", { guestId: "guest-1" }), { customerId: "guest-1" });
});

import { buildAuditRecord } from "../src/services/auditRecords.js";

test("audit records share required actor, entity, details and timestamp fields", () => {
  const createdAt = { serverTimestamp: true };
  assert.deepEqual(buildAuditRecord({
    action: "record_created", entityType: "customer", entityId: "customer-1",
    actorUid: "employee-1", createdAt, details: { source: "POS" }, sourceModule: "sales", exportFormat: "CSV", exportedEventCount: 4
  }), {
    action: "record_created", entityType: "customer", entityId: "customer-1",
    actorUid: "employee-1", createdBy: "employee-1", createdAt, details: { source: "POS" }, schemaVersion: 1, storeId: "burgr-labb", sourceModule: "sales", exportFormat: "CSV", exportedEventCount: 4
  });
  assert.throws(() => buildAuditRecord({
    action: "record_created", entityType: "customer", entityId: "customer-1", createdAt
  }), /actor UID/);
  assert.throws(() => buildAuditRecord({
    action: "record_created", entityType: "customer", entityId: "customer-1", actorUid: "employee-1", createdAt
  }), /source module/);
});


test("all known audit-writing modules use the shared versioned audit builder", () => {
  const auditWriters = [
    "src/modules/AdminSecurity.jsx",
    "src/modules/RBACCommandCenter.jsx",
    "src/modules/AuditLogForensics.jsx",
    "src/modules/SettingsHardwareWorkbench.jsx",
    "src/modules/DataManagement.jsx",
    "src/modules/TransactionsSalesLedgerCommandCenter.jsx",
    "src/modules/RecentOrdersReceipts.jsx",
    "src/modules/TablesFloorPlan.jsx",
    "src/modules/ExpensesPayablesCommandCenter.jsx",
    "src/modules/AccountingTaxCommandCenter.jsx",
    "src/modules/PurchasingCommandCenter.jsx",
    "src/modules/SuppliersCommandCenter.jsx",
    "src/modules/CustomersCommandCenter.jsx",
    "src/services/financeTransactions.js",
    "src/services/workforceTransactions.js",
    "src/services/purchasingTransactions.js",
    "src/services/salesLedgerTransactions.js"
  ];
  for (const file of auditWriters) {
    const source = readFileSync(join(process.cwd(), file), "utf8");
    assert.match(source, /buildAuditRecord\s*\(/, `${file} must use the shared audit builder.`);
    const rawWrites = source.split("\n").filter(line =>
      /auditLogs|auditRef\(\)/.test(line)
      && /addDoc|setDoc|tx\.set/.test(line)
      && !/buildAuditRecord/.test(line)
    );
    assert.deepEqual(rawWrites, [], `${file} contains an audit write that bypasses the shared audit builder.`);
  }
});


test("branch-aware modules persist canonical branch identities", () => {
  const branchWriters = [
    "src/modules/SettingsHardwareWorkbench.jsx",
    "src/modules/AccountingTaxCommandCenter.jsx",
    "src/modules/PurchasingCommandCenter.jsx",
    "src/services/financeTransactions.js",
    "src/services/workforceTransactions.js"
  ];
  for (const file of branchWriters) {
    const source = readFileSync(join(process.cwd(), file), "utf8");
    assert.match(source, /resolveBranchIdentity/, `${file} must use the shared branch identity resolver.`);
  }
});


test("transaction services enforce domain-specific lifecycle contracts", () => {
  const lifecycleServices = {
    "src/services/orderTransactions.js": ["ORDER_STATUSES", "ORDER_TRANSITIONS"],
    "src/services/financeTransactions.js": ["CASH_SHIFT_TRANSITIONS"],
    "src/services/workforceTransactions.js": ["ATTENDANCE_STATUS_BY_EVENT", "ATTENDANCE_TRANSITIONS", "PAYROLL_TRANSITIONS"],
    "src/services/purchasingTransactions.js": ["RECEIVABLE_PURCHASE_ORDER_STATUSES", "BLOCKED_SUPPLIER_BILL_PAYMENT_STATUSES", "SUPPLIER_BILL_TRANSITIONS"],
    "src/modules/ReservationsCommandCenter.jsx": ["RESERVATION_STATUSES", "RESERVATION_TRANSITIONS"],
    "src/modules/AccountingTaxCommandCenter.jsx": ["ACCOUNTING_JOURNAL_STATUSES", "ACCOUNTING_JOURNAL_TRANSITIONS"]
  };
  for (const [file, contracts] of Object.entries(lifecycleServices)) {
    const source = readFileSync(join(process.cwd(), file), "utf8");
    assert.match(source, /transactionLifecycle\.js/, `${file} must import shared lifecycle definitions.`);
    for (const contract of contracts) {
      assert.match(source, new RegExp(`\\b${contract}\\b`), `${file} must enforce ${contract}.`);
    }
  }
});


test("Firebase Auth explicitly persists browser sessions across refresh and browser restarts", () => {
  const source = readFileSync(join(process.cwd(), "src/firebase.js"), "utf8");
  assert.match(source, /browserLocalPersistence/);
  assert.match(source, /initializeAuth\(app,\s*\{\s*persistence:\s*browserLocalPersistence\s*\}\)/);
});

test("core operational modules subscribe to live Firestore updates", () => {
  const realtimeModules = [
    "src/modules/PointOfSale.jsx",
    "src/modules/KitchenDisplay.jsx",
    "src/modules/OrderQueueRequests.jsx",
    "src/modules/RecentOrdersReceipts.jsx",
    "src/modules/CustomersCommandCenter.jsx",
    "src/modules/GuestExperience.jsx",
    "src/modules/ReservationsCommandCenter.jsx",
    "src/modules/TablesFloorPlan.jsx",
    "src/modules/ProductsMenuCommandCenter.jsx",
    "src/modules/InventoryStocktakesCommandCenter.jsx",
    "src/modules/WasteSpoilageCommandCenter.jsx",
    "src/modules/RecipesCostingCommandCenter.jsx",
    "src/modules/PurchasingCommandCenter.jsx",
    "src/modules/SuppliersCommandCenter.jsx",
    "src/modules/CashManagementCommandCenter.jsx",
    "src/modules/PeopleWorkforce.jsx",
    "src/modules/AccountingTaxCommandCenter.jsx",
    "src/modules/ExpensesPayablesCommandCenter.jsx",
    "src/modules/RBACCommandCenter.jsx",
    "src/modules/SettingsHardwareWorkbench.jsx",
    "src/modules/AdminSecurity.jsx",
    "src/modules/AuditLogForensics.jsx",
    "src/modules/TransactionsSalesLedgerCommandCenter.jsx"
  ];
  for (const file of realtimeModules) {
    const source = readFileSync(join(process.cwd(), file), "utf8");
    assert.match(source, /\bonSnapshot\s*\(/, `${file} must subscribe to live Firestore changes.`);
  }
});


test("critical transaction services retain idempotency guards", () => {
  const guards = [
    ["src/services/orderTransactions.js", /currentStatus\s*===\s*["']completed["']/],
    ["src/services/salesLedgerTransactions.js", /ledgerSnap\.exists\(\)/],
    ["src/services/loyaltyTransaction.js", /ledgerSnap\.exists\(\)/],
    ["src/services/purchasingTransactions.js", /receiptRef\)\)\.exists\(\)/],
    ["src/services/purchasingTransactions.js", /if\(p\.exists\(\)\)return\s*\{duplicate:true\}/],
    ["src/services/purchasingTransactions.js", /snaps\[1\]\.exists\(\).*payment run was already posted/],
    ["src/services/purchasingTransactions.js", /paymentSnaps\[i\]\.exists\(\)/],
    ["src/services/financeTransactions.js", /if\(existing\.exists\(\)\)\s*return/]
  ];
  for (const [file, pattern] of guards) {
    const source = readFileSync(join(process.cwd(), file), "utf8");
    assert.match(source, pattern, `${file} must protect against duplicate transaction writes.`);
  }
});


test("critical write modules use the shared Firestore error normalizer", () => {
  for (const file of [
    "src/modules/ReservationsCommandCenter.jsx",
    "src/modules/ExpensesPayablesCommandCenter.jsx",
    "src/modules/AccountingTaxCommandCenter.jsx"
  ]) {
    const source = readFileSync(join(process.cwd(), file), "utf8");
    assert.match(source, /normalizeFirestoreError/, `${file} must normalize Firebase errors consistently.`);
  }
});

test("critical module listeners surface Firestore read failures instead of hiding them as empty data", () => {
  const errorSignals = {
    "src/modules/PointOfSale.jsx": ["Customer access:", "Table access:"],
    "src/modules/OrderQueueRequests.jsx": ["Inventory availability:"],
    "src/modules/RecentOrdersReceipts.jsx": ["Receipt controls:"],
    "src/modules/WasteSpoilageCommandCenter.jsx": ["Staff access failed:", "Staff directory access failed:", "Sales history access failed:"],
    "src/modules/InventoryStocktakesCommandCenter.jsx": ["Staff profile access:"],
    "src/modules/PurchasingCommandCenter.jsx": ["Audit trail:", "Staff profile:"],
    "src/modules/SuppliersCommandCenter.jsx": ["Supplier audit trail:", "Staff profile:", "Supplier price history:"],
    "src/modules/AdminSecurity.jsx": ["Staff directory could not be loaded:", "Store settings could not be loaded:"]
  };
  for (const [file, messages] of Object.entries(errorSignals)) {
    const source = readFileSync(join(process.cwd(), file), "utf8");
    for (const message of messages) {
      assert.ok(source.includes(message), `${file} must expose the ${message} Firestore error.`);
    }
  }
});


test("POS entry points share one transaction ID across sales and kitchen records", () => {
  const pos = readFileSync(join(process.cwd(), "src/modules/PointOfSale.jsx"), "utf8");
  const posService = readFileSync(join(process.cwd(), "src/services/posOrderTransactions.js"), "utf8");
  const legacyPos = readFileSync(join(process.cwd(), "src/modules/SalesKitchen.jsx"), "utf8");
  assert.match(pos, /createPosOrderTransaction/);
  assert.match(posService, /const salesRef = doc\(collection\(db, "stores", store, "sales"\)\)/);
  assert.match(posService, /const kitchenRef = doc\(db, "stores", store, "kitchen", salesRef\.id\)/);
  assert.match(posService, /transactionId: salesRef\.id/);
  assert.match(posService, /transaction\.set\(salesRef, salesPayload\)/);
  assert.match(posService, /transaction\.set\(kitchenRef, \{ \.\.\.salesPayload, salesOrderId: salesRef\.id \}\)/);
  assert.match(posService, /orderNumber = "BL-" \+ salesRef\.id\.slice\(-8\)\.toUpperCase\(\)/);
  assert.match(posService, /buildRecordMetadata/);
  assert.match(posService, /sourceModule: "pos"/);
  assert.match(posService, /actorUid: actor/);
  assert.match(legacyPos, /createPosOrderTransaction/);
  assert.match(legacyPos, /updateOrderStatusTransaction/);
  for (const source of [posService]) {
    assert.match(source, /schemaVersion:\s*1/);
    assert.match(source, /sourceModule:\s*"pos"/);
    assert.match(source, /buildRecordMetadata/);
    assert.match(source, /actorUid: actor/);
  }
});

test("KDS status changes use the shared synchronized lifecycle service", () => {
  const source = readFileSync(join(process.cwd(), "src/modules/KitchenDisplay.jsx"), "utf8");
  const service = readFileSync(join(process.cwd(), "src/services/orderTransactions.js"), "utf8");
  assert.match(source, /updateOrderStatusTransaction/);
  assert.match(source, /updateKitchenItemStateTransaction/);
  assert.match(source, /recallKitchenItemsTransaction/);
  assert.match(service, /tx\.update\(salesRef/);
  assert.match(service, /tx\.update\(kitchenRef/);
  assert.match(service, /actorUid/);
  const legacyPos = readFileSync(join(process.cwd(), "src/modules/SalesKitchen.jsx"), "utf8");
  assert.match(legacyPos, /updateOrderStatusTransaction/);
  assert.match(legacyPos, /prepareLoyaltyReward/);
});


test("Order Queue uses the shared order lifecycle transaction", () => {
  const source = readFileSync(join(process.cwd(), "src/modules/OrderQueueRequests.jsx"), "utf8");
  const service = readFileSync(join(process.cwd(), "src/services/orderTransactions.js"), "utf8");
  assert.match(source, /updateOrderStatusTransaction/);
  const queueAction = source.slice(source.indexOf("async function setOrderStatus"), source.indexOf("async function accept"));
  assert.doesNotMatch(queueAction, /tx\.update/);
  assert.match(service, /const updates = \{ status, updatedAt: now, updatedBy: actorUid, actorUid \}/);
  assert.match(service, /rejectedBy = actorUid/);
});


test("Kitchen Display consumes live POS tickets and renders modifiers and add-ons", () => {
  const source = readFileSync(join(process.cwd(), "src/modules/KitchenDisplay.jsx"), "utf8");
  assert.match(source, /onSnapshot\(collection\(db,"stores",STORE,"kitchen"\)/);
  assert.match(source, /t\.items\|\|t\.ticketItems/);
  assert.match(source, /\[\.\.\.\(i\.modifiers\|\|\[\]\),\.\.\.\(i\.addOns\|\|\[\]\)\]\.map/);
  assert.match(source, /i\.notes/);
  assert.match(source, /i\.removals/);
  assert.match(source, /m\.quantity/);
  assert.match(source, /t\.queueReference/);
  assert.match(source, /channelOf\(t\)/);
});


test("Order Queue and KDS route status changes through the shared lifecycle contract", () => {
  const queue = readFileSync(join(process.cwd(), "src/modules/OrderQueueRequests.jsx"), "utf8");
  const kds = readFileSync(join(process.cwd(), "src/modules/KitchenDisplay.jsx"), "utf8");
  const service = readFileSync(join(process.cwd(), "src/services/orderTransactions.js"), "utf8");
  assert.match(queue, /updateOrderStatusTransaction/);
  const queueAction = queue.slice(queue.indexOf("async function setOrderStatus"), queue.indexOf("async function accept"));
  assert.doesNotMatch(queueAction, /tx\.update/);
  assert.match(kds, /updateOrderStatusTransaction/);
  assert.match(kds, /updateKitchenItemStateTransaction/);
  assert.match(kds, /recallKitchenItemsTransaction/);
  assert.match(kds, /t\.kdsItemStates\?\./);
  assert.match(service, /kdsItemStates: states/);
  assert.match(service, /action: "order_status_changed"/);
});


test("POS snapshots validated menu BOM versions and completion resolves nested prep recipes", () => {
  const pos = readFileSync(join(process.cwd(), "src/services/posOrderTransactions.js"), "utf8");
  const orders = readFileSync(join(process.cwd(), "src/services/orderTransactions.js"), "utf8");
  assert.match(pos, /flattenRecipe/);
  assert.match(pos, /recipeComponents/);
  assert.match(pos, /recipeVersionId/);
  assert.match(pos, /recipeCostSnapshot/);
  assert.match(orders, /collectRecipeNeeds/);
  assert.match(orders, /component\.recordType === "raw_material"/);
  assert.match(orders, /stockMode === "stocked"/);
});


test("SalesKitchen uses shared POS pricing, recipe and order lifecycle services", () => {
  const salesKitchen = readFileSync(join(process.cwd(), "src/modules/SalesKitchen.jsx"), "utf8");
  const pos = readFileSync(join(process.cwd(), "src/services/posOrderTransactions.js"), "utf8");
  const ledger = readFileSync(join(process.cwd(), "src/services/salesLedgerTransactions.js"), "utf8");
  assert.match(salesKitchen, /createPosOrderTransaction/);
  assert.match(salesKitchen, /updateOrderStatusTransaction/);
  assert.match(salesKitchen, /calculateOrderPricing/);
  const placeOrder = salesKitchen.slice(salesKitchen.indexOf("async function placeOrder"), salesKitchen.indexOf("async function updateStatus"));
  assert.doesNotMatch(placeOrder, /runTransaction/);
  assert.match(pos, /taxBreakdown/);
  assert.match(pos, /discountBreakdown/);
  assert.match(ledger, /customerTaxAmount/);
  assert.match(ledger, /netRevenue/);
});


test("Recent Orders settles payments against the Sales record instead of inferring payment from kitchen completion", () => {
  const recent = readFileSync(join(process.cwd(), "src/modules/RecentOrdersReceipts.jsx"), "utf8");
  const ledger = readFileSync(join(process.cwd(), "src/services/salesLedgerTransactions.js"), "utf8");
  assert.match(recent, /postSaleToLedger/);
  assert.match(recent, /postSaleRefundTransaction/);
  assert.match(recent, /paymentStatusLabel/);
  assert.match(ledger, /postSaleRefundTransaction/);
  assert.match(ledger, /cash_refund/);
  assert.match(ledger, /cashRefunds/);
  assert.match(recent, /paymentStatus/);
  assert.match(recent, /const settled=o=>\["paid","settled"\]/);
  assert.match(recent, /amountDue\?\?o\?\.total/);
  assert.match(ledger, /paymentStatus: "paid"/);
  assert.match(ledger, /tx\.update\(saleRef/);
  assert.match(ledger, /changeGiven/);
});
