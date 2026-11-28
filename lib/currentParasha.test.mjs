import { strict as assert } from "node:assert";
import { test } from "node:test";
import { getCurrentParashot } from "./currentParasha.ts";

const nav = [{
  name: "test",
  parashot: [
    { name: "Vájislách", slug: "Vajislach", available: true },
    { name: "Vájésev", slug: "Vajesev", available: true },
    { name: "Ácháré Mot", slug: "Achare-Mot", available: true },
    { name: "Mátot", slug: "Matot", available: true },
    { name: "Mászé", slug: "Masze", available: true },
    { name: "Berésit", slug: "Beresit", available: true },
    { name: "Korách", slug: "Korach", available: false },
  ],
}];

function on(date) {
  return getCurrentParashot(new Date(`${date}T12:00:00`), nav);
}

test("the local week changes on Sunday, not during Saturday", () => {
  assert.equal(on("2026-11-28")[0].slug, "Vajislach");
  assert.equal(on("2026-11-29")[0].slug, "Vajesev");
});

test("holiday readings are skipped, including across the annual cycle", () => {
  assert.equal(on("2024-04-27")[0].slug, "Achare-Mot");
  assert.equal(on("2024-10-19")[0].slug, "Beresit");
  // The second day of Pesach is a holiday in the diaspora, but not in Israel.
  assert.equal(on("2022-04-23")[0].slug, "Achare-Mot");
});

test("double readings preserve both parts in order", () => {
  assert.deepEqual(on("2024-08-03").map((p) => p.slug), ["Matot", "Masze"]);
});

test("unavailable and absent portions are not replaced with another reading", () => {
  assert.deepEqual(on("2026-06-20")[0], { name: "Korách", slug: "Korach", available: false });
  assert.equal(getCurrentParashot(new Date("2026-06-20T12:00:00"), [])[0].available, false);
});
