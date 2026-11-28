import { getSedra, HDate } from "@hebcal/core";
import type { NavBook, NavParasha } from "./types";

// Hebcal's 1-based Torah portion numbers mapped to the vault's URL slugs.
const PARASHA_SLUGS = [
  "Beresit", "Noach", "Lech-lecha", "Vajera", "Chaje-Szara", "Toldot",
  "Vajece", "Vajislach", "Vajesev", "Mikec", "Vajigas", "Vajechi",
  "Smot", "Vaera", "Bo", "Besalach", "Jitro", "Mispatim", "Truma",
  "Tecave", "Ki-tisza", "Vajakhel", "Pekude", "Vajikra", "Cav",
  "Smini", "Tazria", "Mecora", "Achare-Mot", "Kedosim", "Emor",
  "Behar", "Bechukotaj", "Bamidbar", "Naszo", "Behaalotecha", "Slach",
  "Korach", "Chukat", "Balak", "Pinchasz", "Matot", "Masze",
  "Devarim", "Vaetchanan", "Ekev", "Ree", "Softim", "Ki-tece",
  "Ki-tavo", "Nicavim", "Vajelech", "Haazinu",
] as const;

export function getCurrentParashot(date: Date, nav: NavBook[]): NavParasha[] {
  let day = new HDate(date);
  let reading = getSedra(day.getFullYear(), false).lookup(day);

  while (reading.chag) {
    day = reading.hdate.add(7, "days");
    reading = getSedra(day.getFullYear(), false).lookup(day);
  }

  if (reading.num === undefined) {
    throw new Error("Hebcal returned a regular reading without a portion number");
  }

  const numbers = Array.isArray(reading.num) ? reading.num : [reading.num];
  return numbers.map((number, index) => {
    const slug = PARASHA_SLUGS[number - 1];
    if (!slug) throw new Error(`Unknown Hebcal portion number: ${number}`);
    return nav.flatMap((book) => book.parashot).find((parasha) => parasha.slug === slug)
      ?? { slug, name: reading.parsha[index], available: false };
  });
}
