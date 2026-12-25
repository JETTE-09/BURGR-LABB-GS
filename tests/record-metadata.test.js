import test from "node:test";
import assert from "node:assert/strict";
import { buildRecordScope, RECORD_SCHEMA_VERSION } from "../src/config/recordSchema.js";
import { buildRecordMetadata } from "../src/services/recordMetadata.js";
import { buildAuditRecord } from "../src/services/auditRecords.js";

test("new records receive the canonical versioned store scope", () => {
  assert.equal(RECORD_SCHEMA_VERSION, 1);
  assert.deepEqual(buildRecordScope(), {
    schemaVersion: 1,
    storeId: "burgr-labb"
  });
  assert.deepEqual(buildRecordScope({ branchName: " Main   Branch " }), {
    schemaVersion: 1,
    storeId: "burgr-labb",
    branchId: "main-branch",
    branchName: "Main Branch"
  });
});

test("new records receive the shared creation and update metadata", () => {
  const timestamp = { serverTimestamp: true };
  assert.deepEqual(buildRecordMetadata({ actorUid: " employee-1 ", timestamp }), {
    schemaVersion: 1,
    storeId: "burgr-labb",
    createdAt: timestamp,
    createdBy: "employee-1",
    updatedAt: timestamp,
    updatedBy: "employee-1"
  });
});

test("updates preserve original creation metadata and refresh update metadata", () => {
  const originalCreatedAt = { seconds: 100 };
  const nextTimestamp = { serverTimestamp: true };
  assert.deepEqual(buildRecordMetadata({
    actorUid: "employee-2", timestamp: nextTimestamp,
    existing: { createdAt: originalCreatedAt, createdBy: "employee-1" },
    branchId: "branch-001", branchName: "Renamed Main"
  }), {
    schemaVersion: 1,
    storeId: "burgr-labb",
    branchId: "branch-001",
    branchName: "Renamed Main",
    createdAt: originalCreatedAt,
    createdBy: "employee-1",
    updatedAt: nextTimestamp,
    updatedBy: "employee-2"
  });
});

test("audit records share the same versioned store and branch scope", () => {
  const record = buildAuditRecord({
    action: "record_created",
    entityType: "customer",
    entityId: "customer-1",
    actorUid: "employee-1",
    sourceModule: "customers",
    createdAt: { serverTimestamp: true },
    branchName: "Main Branch"
  });
  assert.equal(record.schemaVersion, 1);
  assert.equal(record.storeId, "burgr-labb");
  assert.equal(record.actorUid, "employee-1");
  assert.equal(record.createdBy, "employee-1");
  assert.equal(record.branchId, "main-branch");
  assert.equal(record.branchName, "Main Branch");
});

test("metadata rejects missing actors and timestamps", () => {
  assert.throws(() => buildRecordMetadata({ actorUid: "", timestamp: 1 }), /actor UID/);
  assert.throws(() => buildRecordMetadata({ actorUid: "employee-1" }), /timestamp/);
});

test("audit records reject incomplete actor or source identity", () => {
  assert.throws(() => buildAuditRecord({
    action: "record_created", entityType: "customer", entityId: "customer-1",
    createdAt: 1, sourceModule: "customers"
  }), /actor UID/);
  assert.throws(() => buildAuditRecord({
    action: "record_created", entityType: "customer", entityId: "customer-1",
    actorUid: "employee-1", createdAt: 1
  }), /source module/);
});
