import { strict as assert } from "node:assert";
import { test } from "node:test";
import { highlightNameChanges } from "./nameChanges.ts";

test("highlights changed names and inflections without highlighting links or other words", () => {
  const before = "**Júda** és Júdának [[Júda|jegyzet]]";
  const after = "**Jehuda** és Jehudának [[Júda|jegyzet]]";
  assert.deepEqual(highlightNameChanges(before, after).filter((part) => part.changed).map((part) => part.text),
    ["Júda", "Júdának"]);
  assert.deepEqual(highlightNameChanges(after, before).filter((part) => part.changed).map((part) => part.text),
    ["Jehuda", "Jehudának"]);
  assert.equal(highlightNameChanges(before, after).map((part) => part.text).join(""), before);
});

test("preserves text when token counts differ", () => {
  const parts = highlightNameChanges("a-b", "a b");
  assert.equal(parts.map((part) => part.text).join(""), "a-b");
  assert.ok(parts.some((part) => part.changed));
});
