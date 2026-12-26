import test from "node:test";
import assert from "node:assert/strict";
import {
  requireText, requireActorUid, requireTimestamp, requirePositiveAmount,
  requireNonNegativeAmount, normalizeFirestoreError
} from "../src/services/recordValidation.js";

test("required text and actor identity are normalized and validated", () => {
  assert.equal(requireText("  receipt-1  ", "Receipt ID"), "receipt-1");
  assert.equal(requireActorUid(" employee-1 "), "employee-1");
  assert.throws(() => requireText("  ", "Receipt ID"), /Receipt ID is required/);
  assert.throws(() => requireActorUid(""), /actor UID is required/i);
});

test("timestamps must be explicitly supplied", () => {
  const timestamp = { serverTimestamp: true };
  assert.equal(requireTimestamp(timestamp), timestamp);
  assert.throws(() => requireTimestamp(null), /Timestamp is required/);
});

test("amount validators reject invalid values and normalize valid numeric input", () => {
  assert.equal(requirePositiveAmount("12.50", "Payment"), 12.5);
  assert.equal(requireNonNegativeAmount("0", "Unit cost"), 0);
  for (const value of [undefined, null, "", "NaN", Infinity, 0, -1]) {
    assert.throws(() => requirePositiveAmount(value, "Payment"), /positive number/);
  }
  for (const value of [undefined, null, "NaN", Infinity, -0.01]) {
    assert.throws(() => requireNonNegativeAmount(value, "Unit cost"), /zero or greater/);
  }
});

test("Firestore errors map to consistent user-facing messages", () => {
  assert.match(normalizeFirestoreError({ code: "permission-denied" }), /do not have permission/i);
  assert.match(normalizeFirestoreError({ code: "auth/unauthenticated" }), /session has expired/i);
  assert.match(normalizeFirestoreError({ code: "unavailable" }), /temporarily unavailable/i);
  assert.match(normalizeFirestoreError({ code: "not-found" }), /could not be found/i);
  assert.equal(normalizeFirestoreError({ message: "Specific failure" }), "Specific failure");
  assert.equal(normalizeFirestoreError({}, "Fallback message"), "Fallback message");
});
