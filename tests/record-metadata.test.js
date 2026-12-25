import test from "node:test";
import assert from "node:assert/strict";
import { buildRecordMetadata } from "../src/services/recordMetadata.js";

test("new records receive the shared creation and update metadata", () => {
  const timestamp = { serverTimestamp: true };
  assert.deepEqual(buildRecordMetadata({ actorUid: " employee-1 ", timestamp }), {
    createdAt: timestamp, createdBy: "employee-1",
    updatedAt: timestamp, updatedBy: "employee-1"
  });
});

test("updates preserve original creation metadata and refresh update metadata", () => {
  const originalCreatedAt = { seconds: 100 };
  const nextTimestamp = { serverTimestamp: true };
  assert.deepEqual(buildRecordMetadata({
    actorUid: "employee-2", timestamp: nextTimestamp,
    existing: { createdAt: originalCreatedAt, createdBy: "employee-1" }
  }), {
    createdAt: originalCreatedAt, createdBy: "employee-1",
    updatedAt: nextTimestamp, updatedBy: "employee-2"
  });
});

test("metadata rejects missing actors and timestamps", () => {
  assert.throws(() => buildRecordMetadata({ actorUid: "", timestamp: 1 }), /actor UID/);
  assert.throws(() => buildRecordMetadata({ actorUid: "employee-1" }), /timestamp/);
});
