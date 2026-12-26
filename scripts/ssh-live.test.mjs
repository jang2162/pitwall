import assert from "node:assert/strict";
import { test } from "node:test";

import { testsRun } from "./ssh-live.mjs";

test("the number of tests is read with and without colours", () => {
  const plain = "     Summary [   4.283s] 8 tests run: 8 passed, 285 skipped\n";
  const coloured =
    "\u001b[32;1m     Summary\u001b[0m [   4.283s] \u001b[1m8\u001b[0m tests run: \u001b[1m8\u001b[0m \u001b[32;1mpassed\u001b[0m\n";
  assert.equal(testsRun(plain), 8);
  assert.equal(testsRun(coloured), 8);
  assert.equal(testsRun("Summary [ 0.1s] \u001b[1m1\u001b[0m test run: 1 passed"), 1);
  assert.equal(testsRun("error: no tests to run"), 0);
});
