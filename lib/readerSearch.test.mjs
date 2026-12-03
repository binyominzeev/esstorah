import { strict as assert } from "node:assert";
import { test } from "node:test";
import { findTextMatches } from "./readerSearch.ts";

test("finds case-insensitive matches with original offsets", () => {
  assert.deepEqual(findTextMatches("Áldás és áldás", "áLDÁS"), [
    { start: 0, end: 5 }, { start: 9, end: 14 },
  ]);
  assert.deepEqual(findTextMatches("alma", "  "), []);
  assert.deepEqual(findTextMatches("alma", "körte"), []);
  assert.deepEqual(findTextMatches("😀 és 😀", "😀"), [
    { start: 0, end: 2 }, { start: 6, end: 8 },
  ]);
});

test("matches pointed Hebrew using either pointed or unpointed input", () => {
  const text = "בְּרֵאשִׁ֖ית בָּרָ֣א";
  assert.deepEqual(findTextMatches(text, "בראשית"), [{ start: 0, end: 12 }]);
  assert.deepEqual(findTextMatches(text, "בָּרָא"), [{ start: 0, end: 6 }, { start: 13, end: 20 }]);
  assert.deepEqual(findTextMatches(text, "בְּרֵאשִׁית"), [{ start: 0, end: 12 }]);
});
