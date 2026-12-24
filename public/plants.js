// What to say about a plant: when it needs water, and what a health check means.

const DAY = 86_400_000;
const midnight = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
// Whole calendar days from a to b, where the owner is. Rounded, because a day can have 23 or 25 hours.
export const daysBetween = (a, b) => Math.round((midnight(b) - midnight(a)) / DAY);
const count = (n) => `${n} day${n === 1 ? '' : 's'}`;

// { days: until water is due (negative: late, null: unknown), text, due }
export function watering(plant, now = new Date()) {
  if (plant.archived_at) return { days: null, due: false, text: 'Archived' };
  if (isDead(plant)) return { days: null, due: false, text: 'No water needed' };
  if (!plant.water_days) return { days: null, due: false, text: 'No schedule yet' };
  if (!plant.watered_at) return { days: null, due: true, text: 'Check the soil' };
  const days = plant.water_days - daysBetween(new Date(plant.watered_at), now);
  const text = days < 0 ? `Water ${count(-days)} late` : days === 0 ? 'Water today' : days === 1 ? 'Water tomorrow' : `Water in ${count(days)}`;
  return { days, due: days <= 0, text };
}

export const wateredToday = (plant, now = new Date()) => !!plant.watered_at && daysBetween(new Date(plant.watered_at), now) === 0;
const isDead = (plant) => plant.result?.state === 'dead';

// Those that need water first, the latest at the top; then by when they will.
export const byThirst = (plants, now) => {
  const rank = (p) => { const w = watering(p, now); return w.days ?? (w.due ? 0 : Infinity); };
  return [...plants].sort((a, b) => (rank(a) === rank(b) ? a.name.localeCompare(b.name) : rank(a) - rank(b)));
};

// Whether the server is probably still at a photo saved at this time. After that, reading it must have failed.
export const stillReading = (since, now = Date.now()) => !!since && now - Date.parse(since) < 60_000;

export const STATES = {
  healthy: { title: 'Alive and well', short: 'Healthy', tone: 'good' },
  struggling: { title: 'Alive, but struggling', short: 'Struggling', tone: 'warn' },
  dying: { title: 'Barely alive', short: 'Barely alive', tone: 'bad' },
  dead: { title: 'Looks dead', short: 'Looks dead', tone: 'dead' },
  unclear: { title: "Can't tell from this photo", short: 'Unclear', tone: 'unknown' },
};

export const NEEDS = {
  water: { more: 'Needs more water', less: 'Needs less water', ok: 'Water is right', unclear: "Water: can't tell" },
  light: { more: 'Needs more sun', less: 'Needs less sun', ok: 'Sun is right', unclear: "Sun: can't tell" },
};
