export function resolveGuestMembershipTier(guest) {
  for (const value of [guest?.membershipTier, guest?.loyaltyTier, guest?.tier]) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "Member";
}

export function buildGuestMembershipTierFields(value) {
  const tier = typeof value === "string" && value.trim() ? value.trim() : "Member";
  return { membershipTier: tier, loyaltyTier: tier };
}
