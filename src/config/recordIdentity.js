// Canonical document-ID fields and supported legacy aliases.
// Firestore document IDs remain the source of truth; these helpers normalize
// the references carried between module records.
export const ENTITY_ID_FIELDS = Object.freeze({
  customer: "customerId",
  employee: "employeeUid",
  product: "productId",
  supplier: "supplierId",
  transaction: "transactionId"
});

const ID_ALIASES = Object.freeze({
  customer: Object.freeze(["customerId", "guestId", "id"]),
  employee: Object.freeze(["employeeUid", "uid", "id"]),
  product: Object.freeze(["productId", "id"]),
  supplier: Object.freeze(["supplierId", "id"]),
  transaction: Object.freeze(["transactionId", "saleId", "orderId", "receiptId", "id"])
});

export function resolveEntityId(entity, value) {
  const aliases = ID_ALIASES[entity];
  if (!aliases) throw new Error(`Unsupported entity identity type: ${entity}`);
  if (typeof value === "string") return value.trim() || null;
  if (!value || typeof value !== "object") return null;
  for (const field of aliases) {
    const candidate = value[field];
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
  }
  return null;
}

export function entityIdentity(entity, value) {
  const field = ENTITY_ID_FIELDS[entity];
  if (!field) throw new Error(`Unsupported entity identity type: ${entity}`);
  const id = resolveEntityId(entity, value);
  return id ? { [field]: id } : {};
}
