/** A lamp that was off gets a missed schedule change unasked only when nothing on it changed. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { catchUp, ruleSum } from "../src/net/catchUp";

test("the version from before is replaced, an edit made on the lamp is not", () => {
  assert.equal(catchUp(1, 2, 1), "send");
  assert.equal(catchUp(1, 2, 2), "done");
  assert.equal(catchUp(1, 2, 3), "ask");
});

test("a new rule goes to a lamp without it; an id used there for something else is asked about", () => {
  assert.equal(catchUp(null, 2, null), "send");
  assert.equal(catchUp(null, 2, 3), "ask");
});

test("a deletion counts: only the version from before is deleted", () => {
  assert.equal(catchUp(1, null, 1), "send");
  assert.equal(catchUp(1, null, null), "done");
  assert.equal(catchUp(1, null, 3), "ask");
  assert.equal(catchUp(1, 2, null), "ask", "deleted on the lamp meanwhile");
});

test("not known on either side: ask", () => {
  assert.equal(catchUp(undefined, 2, 1), "ask");
  assert.equal(catchUp(1, undefined, 1), "ask");
  assert.equal(catchUp(1, 2, undefined), "ask");
  assert.equal(ruleSum(null, 1), undefined);
  assert.equal(ruleSum(new Map([[1, 5]]), 1), 5);
  assert.equal(ruleSum(new Map(), 1), null);
});
