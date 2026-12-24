import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoyaltyPoints } from "../src/services/loyaltyRewards.js";

test("awards one point for each complete ₱100 spent", () => {
  assert.equal(calculateLoyaltyPoints(99.99), 0);
  assert.equal(calculateLoyaltyPoints(100), 1);
  assert.equal(calculateLoyaltyPoints(199.99), 1);
  assert.equal(calculateLoyaltyPoints(200), 2);
  assert.equal(calculateLoyaltyPoints(550), 5);
});

test("does not award points for invalid or non-positive totals", () => {
  assert.equal(calculateLoyaltyPoints(0), 0);
  assert.equal(calculateLoyaltyPoints(-100), 0);
  assert.equal(calculateLoyaltyPoints(NaN), 0);
  assert.equal(calculateLoyaltyPoints(Infinity), 0);
});
