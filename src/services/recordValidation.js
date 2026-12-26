export function requireText(value, label = "Value") {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${label} is required.`);
  }
  return value.trim();
}

export function requireActorUid(actorUid, label = "A signed-in actor UID") {
  return requireText(actorUid, label);
}

export function requireTimestamp(timestamp, label = "Timestamp") {
  if (timestamp === undefined || timestamp === null) {
    throw new Error(`${label} is required.`);
  }
  return timestamp;
}

export function requirePositiveAmount(value, label = "Amount") {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error(`${label} must be a positive number.`);
  }
  return amount;
}

export function requireNonNegativeAmount(value, label = "Amount") {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0) {
    throw new Error(`${label} must be zero or greater.`);
  }
  return amount;
}

export function normalizeFirestoreError(error, fallback = "The request could not be completed.") {
  const code = String(error?.code || "").toLowerCase().split("/").pop();
  const messages = {
    "permission-denied": "You do not have permission to complete this action.",
    "unauthenticated": "Your session has expired. Sign in again and retry.",
    "unavailable": "The service is temporarily unavailable. Check your connection and retry.",
    "deadline-exceeded": "The request timed out. Check the record before retrying.",
    "already-exists": "This record already exists.",
    "failed-precondition": "The record changed or its current state does not allow this action.",
    "invalid-argument": "Some entered information is invalid.",
    "not-found": "The requested record could not be found."
  };
  if (messages[code]) return messages[code];
  return typeof error?.message === "string" && error.message.trim()
    ? error.message.trim()
    : fallback;
}
