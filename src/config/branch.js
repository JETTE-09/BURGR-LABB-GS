// Stable branch identity shared by workforce and finance records.
// Existing branch labels remain readable through the legacy "branch" field.
export function normalizeBranchLabel(value) {
  return String(value ?? "").trim().replace(/\s+/g, " ");
}

export function branchIdFor(value) {
  const label = normalizeBranchLabel(value);
  if (!label) return null;
  const id = label.normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return id || null;
}

export function resolveBranchIdentity({ branchId, branchName, branch, branchCode } = {}) {
  const name = normalizeBranchLabel(branchName || branch || branchCode);
  if (!name && !branchId) return null;
  const stableId = normalizeBranchLabel(branchId) || branchIdFor(name || branchCode);
  if (!stableId) return null;
  return { branchId: stableId, branchName: name || stableId };
}
