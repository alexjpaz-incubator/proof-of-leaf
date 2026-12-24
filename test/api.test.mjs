// End-to-end API test against a local `wrangler dev` (local D1 + R2, no Cloudflare account needed).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 8803;
const BASE = `http://127.0.0.1:${PORT}`;
const state = mkdtempSync(join(tmpdir(), 'proof-of-leaf-'));
let dev;

before(async () => {
  execFileSync('npx', ['wrangler', 'd1', 'migrations', 'apply', 'proof-of-leaf', '--local', '--persist-to', state], { stdio: 'ignore' });
  dev = spawn('npx', ['wrangler', 'dev', 'test/worker.js', '--local', '--port', String(PORT), '--ip', '127.0.0.1', '--persist-to', state], {
    stdio: 'ignore', detached: true,
  });
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(`${BASE}/api/plants`)).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('wrangler dev did not start');
});

after(() => {
  try { process.kill(-dev.pid); } catch {}
  rmSync(state, { recursive: true, force: true });
});

const call = async (path, opts) => {
  const res = await fetch(BASE + path, opts);
  return { status: res.status, ...(await res.json()) };
};
const snap = (path, tag) => call(path, { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: `jpeg|${tag}` });
const put = (path, json) => call(path, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(json) });
const remove = (path) => call(path, { method: 'DELETE' });
const add = async (tag) => (await snap('/api/plants', tag)).plant;

test('a photo becomes a plant with its type, care and health', async () => {
  const p = await add('healthy');
  assert.deepEqual([p.name, p.species, p.confidence, p.alternatives, p.water_days, p.watered_at], ['Pothos', 'Pothos', 'medium', ['Philodendron'], 7, null]);
  assert.equal(p.care.light, 'Bright, indirect.');
  assert.deepEqual([p.checks[0].result.state, p.checks[0].result.water, p.checks[0].result.light], ['healthy', 'ok', 'more']);
  assert.equal((await fetch(`${BASE}/photos/${p.checks[0].photo}`)).headers.get('content-type'), 'image/jpeg');

  const [listed] = (await call('/api/plants')).plants;
  assert.deepEqual([listed.id, listed.cover, listed.result.state], [p.id, p.checks[0].photo, 'healthy']);

  assert.equal((await remove(`/api/plants/${p.id}`)).status, 200);
  assert.deepEqual((await call('/api/plants')).plants, []);
  assert.equal((await fetch(`${BASE}/photos/${p.checks[0].photo}`)).status, 404);
});

test('a health check knows the plant, and each photo stays in its history', async () => {
  const { id } = await add('healthy');
  await put(`/api/plants/${id}`, { watered_at: new Date(Date.now() - 3 * 86_400_000).toISOString(), notes: 'North window' });
  const { status, plant } = await snap(`/api/plants/${id}/checks`, 'struggling');
  assert.equal(status, 201);
  assert.deepEqual(plant.checks.map((c) => [c.result.state, c.result.water]), [['struggling', 'less'], ['healthy', 'ok']]);
  // The stand-in repeats the prompt in "seen", which is cut at 400 characters.
  for (const fact of ['Type: Pothos', 'Last watered 3 days ago', 'Looks healthy.']) assert.ok(plant.checks[0].result.seen.includes(fact), fact);

  const left = (await remove(`/api/checks/${plant.checks[0].id}`)).plant;
  assert.deepEqual(left.checks.map((c) => c.result.state), ['healthy']);
  await remove(`/api/plants/${id}`);
});

test('dead or alive, without saving anything', async () => {
  const { result } = await snap('/api/quick-check', 'dead');
  assert.deepEqual([result.state, result.actions.length], ['dead', 1]);
  assert.deepEqual((await call('/api/plants')).plants, []);
});

test('no plant in the photo', async () => {
  for (const path of ['/api/plants', '/api/quick-check']) assert.equal((await snap(path, 'cat')).status, 422);
  const { plant } = await snap('/api/plants?anyway', 'cat');
  assert.deepEqual([plant.name, plant.checks[0].result], ['Unnamed plant', null]);
  assert.equal((await snap(`/api/plants/${plant.id}/checks`, 'cat')).status, 422);
  assert.equal((await call(`/api/plants/${plant.id}`)).plant.checks.length, 1);
  await remove(`/api/plants/${plant.id}`);
});

test('sending the same photo again never adds it twice', async () => {
  const p = (await snap('/api/plants?id=photo-0001', 'healthy')).plant;
  assert.equal(p.checks[0].id, 'photo-0001');
  assert.equal((await snap('/api/plants?id=photo-0001', 'healthy')).plant.id, p.id);
  for (let i = 0; i < 2; i++) assert.equal((await snap(`/api/plants/${p.id}/checks?id=photo-0002`, 'dying')).plant.checks.length, 2);
  const { plants } = await call('/api/plants');
  assert.deepEqual([plants.length, plants[0].unread_since], [1, null]);
  assert.equal((await snap('/api/plants?id=no', 'healthy')).status, 400);
  // No plant in it: nothing stays, and the same photo can still be added anyway.
  assert.equal((await snap('/api/plants?id=photo-0003', 'cat')).status, 422);
  assert.equal((await call('/api/plants')).plants.length, 1);
  const cat = (await snap('/api/plants?id=photo-0003&anyway', 'cat')).plant;
  assert.equal(cat.checks[0].id, 'photo-0003');
  for (const { id } of [p, cat]) await remove(`/api/plants/${id}`);
});

test('a photo is read to the end when the app is closed meanwhile', async () => {
  const gone = new AbortController();
  const sent = fetch(`${BASE}/api/plants`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: 'jpeg|slow', signal: gone.signal }).catch(() => {});
  let plants = [];
  const until = async (ready) => {
    for (let i = 0; i < 50; i++) {
      ({ plants } = await call('/api/plants'));
      if (ready()) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.fail('Timed out');
  };
  await until(() => plants[0]?.unread_since); // saved before it is read
  gone.abort();
  await sent;
  await until(() => plants[0].name === 'Pothos');
  await remove(`/api/plants/${plants[0].id}`);
});

test('the photo is kept while the model is down, and read later', async () => {
  const p = await add('down');
  assert.deepEqual([p.name, p.species, p.water_days, p.checks[0].result], ['Unnamed plant', '', null, null]);
  assert.equal((await snap('/api/quick-check', 'down')).status, 503);
  const retry = () => call(`/api/checks/${p.checks[0].id}/retry`, { method: 'POST' });
  assert.equal((await retry()).status, 503);
  await fetch(`${BASE}/api/test/ai-up`);
  const { plant } = await retry();
  assert.deepEqual([plant.name, plant.water_days, plant.checks[0].result.state], ['Pothos', 7, 'healthy']);
  await remove(`/api/plants/${p.id}`);
});

test('an answer in the wrong shape is cleaned up', async () => {
  const p = await add('odd');
  assert.deepEqual([p.name, p.water_days, p.alternatives, p.care.water], ['Unnamed plant', null, [], '']);
  assert.deepEqual([p.checks[0].result.state, p.checks[0].result.water, p.checks[0].result.actions], ['unclear', 'unclear', []]);
  await remove(`/api/plants/${p.id}`);
});

test('correcting the type changes the care, but not a name of your own', async () => {
  const { id } = await add('healthy');
  const fern = (await put(`/api/plants/${id}/species`, { species: 'Fern' })).plant;
  assert.deepEqual([fern.name, fern.species, fern.confidence, fern.alternatives, fern.water_days], ['Fern', 'Fern', '', [], 14]);
  await put(`/api/plants/${id}`, { name: 'Morticia', water_days: 5 });
  const cactus = (await put(`/api/plants/${id}/species`, { species: 'Cactus' })).plant;
  assert.deepEqual([cactus.name, cactus.species, cactus.water_days], ['Morticia', 'Cactus', 14]);
  assert.equal((await put(`/api/plants/${id}/species`, { species: 'down' })).status, 503);
  assert.equal((await call(`/api/plants/${id}`)).plant.species, 'Cactus');
  await remove(`/api/plants/${id}`);
});

test('merging a plant that was added twice', async () => {
  const post = (path, json) => call(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(json) });
  const [a, b, unknown] = [await add('healthy'), await add('struggling'), await add('odd')];
  const watered = '2026-12-01T10:00:00.000Z';
  await put(`/api/plants/${a.id}`, { name: 'Morticia', notes: 'North window', water_days: 5 });
  await put(`/api/plants/${b.id}`, { notes: 'Gift', watered_at: watered });
  assert.equal((await post(`/api/plants/${a.id}/merge`, { into: a.id })).status, 400);
  assert.equal((await post(`/api/plants/${a.id}/merge`, { into: 'nope' })).status, 404);

  const { plant } = await post(`/api/plants/${b.id}/merge`, { into: a.id });
  assert.deepEqual([plant.name, plant.water_days, plant.notes, plant.watered_at], ['Morticia', 5, 'North window\nGift', watered]);
  assert.deepEqual(plant.checks.map((c) => c.id).sort(), [a.checks[0].id, b.checks[0].id].sort());
  assert.equal((await call(`/api/plants/${b.id}`)).status, 404);
  assert.equal((await fetch(`${BASE}/photos/${b.checks[0].photo}`)).status, 200);

  // Into one without a type: it gets this one's.
  const named = (await post(`/api/plants/${a.id}/merge`, { into: unknown.id })).plant;
  assert.deepEqual([named.name, named.species, named.water_days, named.checks.length], ['Morticia', 'Pothos', 5, 3]);

  // A photo that turns out to have no plant takes only itself away.
  const cat = (await snap('/api/plants?id=photo-0009&anyway', 'cat')).plant;
  await post(`/api/plants/${cat.id}/merge`, { into: named.id });
  assert.equal((await snap('/api/plants?id=photo-0009', 'cat')).status, 422);
  assert.equal((await call(`/api/plants/${named.id}`)).plant.checks.length, 3);
  await remove(`/api/plants/${named.id}`);
});

test('archiving a plant and bringing it back', async () => {
  const { id } = await add('healthy');
  const { archived_at: at } = (await put(`/api/plants/${id}`, { archived: true })).plant;
  assert.ok(at);
  assert.equal((await put(`/api/plants/${id}`, { name: 'Lurch' })).plant.archived_at, at);
  assert.equal((await call('/api/plants')).plants[0].archived_at, at);
  assert.equal((await put(`/api/plants/${id}`, { archived: false })).plant.archived_at, null);
  await remove(`/api/plants/${id}`);
});

test('changes that make no sense are refused', async () => {
  const { id } = await add('healthy');
  for (const json of [{ name: ' ' }, { water_days: 0 }, { water_days: 1.5 }, { watered_at: 'soon' }, { watered_at: '2100-01-01' }]) {
    assert.equal((await put(`/api/plants/${id}`, json)).status, 400, JSON.stringify(json));
  }
  assert.equal((await call('/api/plants', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'x' })).status, 415);
  assert.equal((await call('/api/plants/nope')).status, 404);
  await remove(`/api/plants/${id}`);
});
