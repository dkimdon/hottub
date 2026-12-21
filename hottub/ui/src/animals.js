// Which animals are in the tub today.
//
// One animal a day, the same for everyone: drawn from the date, so every
// phone agrees without asking the server.  The day changes at 3 AM (phone
// time), so a late soak keeps its animals.  Never the same animal two days
// running.  Animals arrive one a week from ARRIVALS_START, in the order
// below, so people come across new ones gradually; the penguins (who hate
// the heat) come last.  Every arrived animal, ducklings included, has an
// equal chance.

export const ANIMALS = [
  { id: "ducklings", dir: "", plural: "Ducklings" },
  { id: "puppies", dir: "puppies/", plural: "Labrador puppies" },
  { id: "kittens", dir: "kittens/", plural: "Kittens" },
  { id: "capybaras", dir: "capybaras/", plural: "Capybaras" },
  { id: "sea-otters", dir: "sea-otters/", plural: "Sea otters" },
  { id: "manatees", dir: "manatees/", plural: "Manatees" },
  { id: "penguins", dir: "penguins/", plural: "Penguin chicks" },
];

// The day the ducklings and the puppies are first in the pool ("YYYY-MM-DD");
// each later animal arrives a week after the one before.  Set it to the day
// this goes live.  null means every animal has arrived (test and preview,
// before then); deploy.py refuses to deploy the UI to live while it is null.
export const ARRIVALS_START = "2026-12-20";

const DAY_MS = 24 * 60 * 60 * 1000;
const CHANGES_AT_HOUR = 3;
// Where the no-repeat chain begins when every animal has arrived.
const EPOCH = dayOf("2026-12-01");

function dayOf(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return Date.UTC(y, m - 1, d) / DAY_MS;
}

// The animals' day for a moment: the local date, three hours behind.
export function animalDay(now) {
  const t = new Date(now.getTime() - CHANGES_AT_HOUR * 60 * 60 * 1000);
  return Date.UTC(t.getFullYear(), t.getMonth(), t.getDate()) / DAY_MS;
}

// The animals that have arrived by a day.
export function arrived(day, start = ARRIVALS_START) {
  if (start === null) return ANIMALS;
  const first = dayOf(start);
  if (day < first) return ANIMALS.slice(0, 1);
  return ANIMALS.slice(0, Math.min(ANIMALS.length, 2 + Math.floor((day - first) / 7)));
}

// A well-mixed number from a day, the same on every phone.
function mix(n) {
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
  return (n ^ (n >>> 16)) >>> 0;
}

const chains = new Map();

// The animal for a day.  To avoid repeating yesterday's it needs yesterday's,
// so it walks forward from the start (a few hundred steps a year) and
// remembers the way.  Always from the start, so every phone agrees.
export function animalOn(day, start = ARRIVALS_START) {
  const from = start === null ? EPOCH : dayOf(start);
  if (day < from) return ANIMALS[0];
  if (!chains.has(start)) chains.set(start, []);
  const chain = chains.get(start);
  for (let i = chain.length; i <= day - from; i++) {
    const prev = i > 0 ? chain[i - 1] : null;
    const pool = arrived(from + i, start).filter((a) => a !== prev);
    chain.push(pool[mix(from + i) % pool.length]);
  }
  return chain[day - from];
}

export function todaysAnimal(now = new Date()) {
  return animalOn(animalDay(now));
}
