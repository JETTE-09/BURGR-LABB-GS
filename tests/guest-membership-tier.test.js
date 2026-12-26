import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildGuestMembershipTierFields,
  resolveGuestMembershipTier
} from "../src/services/guestMembershipTier.js";

test("customer membershipTier is the canonical value when legacy tier fields differ", () => {
  assert.equal(resolveGuestMembershipTier({
    membershipTier: "Gold", loyaltyTier: "Silver", tier: "Member"
  }), "Gold");
});

test("legacy loyaltyTier and tier values remain readable", () => {
  assert.equal(resolveGuestMembershipTier({ loyaltyTier: "Platinum" }), "Platinum");
  assert.equal(resolveGuestMembershipTier({ tier: "Silver" }), "Silver");
});

test("missing or blank tier values resolve to Member", () => {
  assert.equal(resolveGuestMembershipTier({ membershipTier: " " }), "Member");
  assert.equal(resolveGuestMembershipTier(null), "Member");
});

test("CRM profile saves mirror the canonical tier into both current and legacy fields", () => {
  assert.deepEqual(buildGuestMembershipTierFields("Gold"), {
    membershipTier: "Gold", loyaltyTier: "Gold"
  });
  assert.deepEqual(buildGuestMembershipTierFields(""), {
    membershipTier: "Member", loyaltyTier: "Member"
  });
});
