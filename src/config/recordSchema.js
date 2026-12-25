import { STORE_ID } from "./store.js";
import { resolveBranchIdentity } from "./branch.js";

// Versioned shared scope for newly written cross-module records.
// Legacy documents remain readable; this contract applies to new writes only.
export const RECORD_SCHEMA_VERSION = 1;

export function buildRecordScope({ branchId, branchName, branch, branchCode } = {}) {
  const identity = resolveBranchIdentity({ branchId, branchName, branch, branchCode });
  return {
    schemaVersion: RECORD_SCHEMA_VERSION,
    storeId: STORE_ID,
    ...(identity || {})
  };
}
