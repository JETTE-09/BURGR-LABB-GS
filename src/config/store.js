// Canonical tenant identity for all BURGR LABB Firestore paths.
// Firebase project identity is configured separately in src/firebase.js.
export const STORE_ID = "burgr-labb";
export const STORE_ROOT = Object.freeze(["stores", STORE_ID]);

export const storePath = (...segments) => [...STORE_ROOT, ...segments];
