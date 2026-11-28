import { strict as assert } from "node:assert";
import { test } from "node:test";
import { getAdjacentWeeks, getCurrentParashot } from "./currentParasha.ts";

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

test("the local week changes at the start of Saturday", () => {
  assert.equal(getCurrentParashot(new Date("2026-11-27T23:59:59"), nav)[0].slug, "Vajislach");
  assert.equal(getCurrentParashot(new Date("2026-11-28T00:00:00"), nav)[0].slug, "Vajesev");
  assert.equal(on("2026-11-28")[0].slug, "Vajesev");
  assert.equal(on("2026-11-29")[0].slug, "Vajesev");
});

test("holiday readings are skipped, including across the annual cycle", () => {
  assert.equal(on("2024-04-27")[0].slug, "Achare-Mot");
  assert.equal(on("2024-04-19")[0].slug, "Mecora");
  assert.equal(on("2024-04-20")[0].slug, "Achare-Mot");
  assert.equal(on("2024-10-19")[0].slug, "Beresit");
  // The second day of Pesach is a holiday in the diaspora, but not in Israel.
  assert.equal(on("2022-04-23")[0].slug, "Achare-Mot");
});

test("double readings preserve both parts in order", () => {
  assert.deepEqual(on("2024-08-02").map((p) => p.slug), ["Matot", "Masze"]);
  assert.equal(on("2024-08-03")[0].slug, "Devarim");
});

test("unavailable and absent portions are not replaced with another reading", () => {
  assert.deepEqual(on("2026-06-19")[0], { name: "Korách", slug: "Korach", available: false });
  assert.equal(getCurrentParashot(new Date("2026-06-19T12:00:00"), [])[0].available, false);
});

test("weekly navigation follows the calendar in both directions", () => {
  const links = getAdjacentWeeks("Vajislach", new Date("2026-11-28T12:00:00"), nav);
  assert.equal(links.previous.parasha.slug, "Vajece");
  assert.equal(links.next.parasha.slug, "Vajesev");
  assert.equal(links.next.parasha.available, true);
});

test("weekly navigation skips holidays and treats double readings as one week", () => {
  const pesach = getAdjacentWeeks("Achare-Mot", new Date("2024-04-27T12:00:00"), nav);
  assert.equal(pesach.previous.parasha.slug, "Mecora");
  assert.equal(pesach.next.parasha.slug, "Kedosim");
  const first = getAdjacentWeeks("Matot", new Date("2024-08-03T12:00:00"), nav);
  const second = getAdjacentWeeks("Masze", new Date("2024-08-03T12:00:00"), nav);
  assert.equal(first.previous.parasha.slug, "Pinchasz");
  assert.equal(first.next.parasha.slug, "Devarim");
  assert.deepEqual(second, first);
  const newCycle = getAdjacentWeeks("Beresit", new Date("2024-10-19T12:00:00"), nav);
  assert.equal(newCycle.previous.parasha.slug, "Haazinu");
  assert.equal(newCycle.previous.parasha.available, false);
  assert.equal(newCycle.next.parasha.slug, "Noach");
});

test("weekly links retain their schedule year and reject mismatched dates", () => {
  const first = getAdjacentWeeks("Vajislach", new Date("2026-11-28T12:00:00"), nav);
  const fromLink = getAdjacentWeeks("Vajesev", new Date("2028-12-01T12:00:00"), nav, first.next.week);
  assert.equal(fromLink.previous.parasha.slug, "Vajislach");
  assert.equal(fromLink.previous.week, first.next.week - 7);
  const mismatched = getAdjacentWeeks("Vajesev", new Date("2026-11-28T12:00:00"), nav, first.previous.week);
  assert.equal(mismatched.previous.parasha.slug, "Vajislach");
  assert.equal(getAdjacentWeeks("Megilat-Eszter", new Date("2026-11-28T12:00:00"), nav), null);
});
