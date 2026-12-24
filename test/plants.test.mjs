import { test } from 'node:test';
import assert from 'node:assert/strict';
import { byThirst, watering, wateredToday } from '../public/plants.js';

const now = new Date(2026, 5, 20, 8);
const plant = (daysAgo, water_days = 7, more = {}) => ({ name: 'P', water_days, watered_at: new Date(2026, 5, 20 - daysAgo, 23).toISOString(), ...more });

test('when a plant needs water, by calendar day', () => {
  const says = (p) => { const { text, due } = watering(p, now); return [text, due]; };
  assert.deepEqual(says(plant(1)), ['Water in 6 days', false]); // 9 hours ago, but yesterday
  assert.deepEqual(says(plant(6)), ['Water tomorrow', false]);
  assert.deepEqual(says(plant(7)), ['Water today', true]);
  assert.deepEqual(says(plant(8)), ['Water 1 day late', true]);
  assert.deepEqual(says(plant(1, 7, { watered_at: null })), ['Check the soil', true]);
  assert.deepEqual(says(plant(1, null)), ['No schedule yet', false]);
  assert.deepEqual(says(plant(30, 7, { result: { state: 'dead' } })), ['No water needed', false]);
  assert.deepEqual(says(plant(30, 7, { archived_at: now.toISOString() })), ['Archived', false]);
  assert.deepEqual([wateredToday(plant(0), now), wateredToday(plant(1), now)], [true, false]);
});

test('the thirstiest first', () => {
  const list = [plant(1, 7, { name: 'later' }), plant(1, null, { name: 'unknown' }), plant(9, 7, { name: 'late' }), plant(0, 7, { name: 'new', watered_at: null })];
  assert.deepEqual(byThirst(list, now).map((p) => p.name), ['late', 'new', 'later', 'unknown']);
});
