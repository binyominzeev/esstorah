import { getSedra, HDate, type SedraResult } from "@hebcal/core";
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

function lookup(day: HDate): SedraResult {
  return getSedra(day.getFullYear(), false).lookup(day);
}

function parashotForReading(reading: SedraResult, nav: NavBook[]): NavParasha[] {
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

function regularReading(day: HDate, direction: 1 | -1): SedraResult {
  let reading = lookup(day);
  while (reading.chag) {
    reading = lookup(reading.hdate.add(7 * direction, "days"));
  }
  return reading;
}

export function getCurrentParashot(date: Date, nav: NavBook[]): NavParasha[] {
  const day = new HDate(date);
  return parashotForReading(regularReading(date.getDay() === 6 ? day.add(1, "days") : day, 1), nav);
}

export interface WeeklyDestination {
  parasha: NavParasha;
  week: number;
}

export function getAdjacentWeeks(
  slug: string,
  date: Date,
  nav: NavBook[],
  week?: number,
): { previous: WeeklyDestination; next: WeeklyDestination } | null {
  if (!PARASHA_SLUGS.some((item) => item === slug)) return null;

  const includesSlug = (reading: SedraResult) =>
    !reading.chag && parashotForReading(reading, nav).some((parasha) => parasha.slug === slug);

  let current: SedraResult | undefined;
  if (week !== undefined && Number.isSafeInteger(week)) {
    const today = new HDate(date);
    // Restrict URL-supplied dates to a reasonable range before passing them to Hebcal.
    if (Math.abs(week - today.abs()) <= 3660) {
      const candidate = lookup(new HDate(week));
      if (candidate.hdate.abs() === week && includesSlug(candidate)) current = candidate;
    }
  }

  if (!current) {
    const today = new HDate(date);
    const upcoming = lookup(today).hdate;
    // Find the closest occurrence, including either half of a double portion.
    for (let distance = 0; distance <= 54 && !current; distance++) {
      const candidates = distance === 0
        ? [upcoming]
        : [upcoming.add(-7 * distance, "days"), upcoming.add(7 * distance, "days")];
      candidates.sort((a, b) => Math.abs(a.abs() - today.abs()) - Math.abs(b.abs() - today.abs()));
      current = candidates.map(lookup).find(includesSlug);
    }
  }
  if (!current) throw new Error(`No scheduled reading found for ${slug}`);

  const destination = (direction: 1 | -1): WeeklyDestination => {
    const reading = regularReading(current.hdate.add(7 * direction, "days"), direction);
    const [parasha] = parashotForReading(reading, nav);
    if (!parasha) throw new Error("Hebcal returned an empty reading");
    return { parasha, week: reading.hdate.abs() };
  };
  return { previous: destination(-1), next: destination(1) };
}
