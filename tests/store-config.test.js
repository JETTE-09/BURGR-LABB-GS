import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { STORE_ID, STORE_ROOT, storePath } from "../src/config/store.js";

function sourceFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(js|jsx)$/.test(entry.name) ? [path] : [];
  });
}

test("the canonical store identity and Firestore root stay aligned", () => {
  assert.equal(STORE_ID, "burgr-labb");
  assert.deepEqual(STORE_ROOT, ["stores", STORE_ID]);
  assert.deepEqual(storePath("sales", "order-1"), ["stores", STORE_ID, "sales", "order-1"]);
  assert.equal(Object.isFrozen(STORE_ROOT), true);
});

test("application modules do not hardcode the store identifier", () => {
  const files = [
    ...sourceFiles(join(process.cwd(), "src", "modules")),
    ...sourceFiles(join(process.cwd(), "src", "auth")),
  ];
  const violations = files.filter((path) => /["']burgr-labb["']/.test(readFileSync(path, "utf8")));
  assert.deepEqual(violations, [], "Use STORE_ID / STORE_ROOT from src/config/store.js instead.");
});
