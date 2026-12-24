import { careFor, checkHealth, identify } from './vision.js';

const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
// Always with status 422, which is how the page knows it.
const NO_PLANT = "There doesn't seem to be a plant in this photo";
const AI_DOWN = "Couldn't read the photo just now. Try again in a minute.";
const UNNAMED = 'Unnamed plant';
const DAY = 86_400_000;

// Sign-in is handled by Cloudflare Access before a request gets here; see the README.
export default {
  async fetch(request, env, ctx) {
    try {
      return await route(request, env, ctx);
    } catch (err) {
      if (err instanceof HttpError) return json({ error: err.message }, err.status);
      console.error(err);
      return json({ error: 'Internal error' }, 500);
    }
  },
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function route(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  let m;
  if (path === '/api/plants' && method === 'GET') return listPlants(env);
  if (path === '/api/plants' && method === 'POST') return inBackground(ctx, addPlant(request, env, url));
  if (path === '/api/quick-check' && method === 'POST') return quickCheck(request, env);
  if ((m = path.match(/^\/api\/plants\/([\w-]+)$/))) {
    if (method === 'GET') return getPlant(env, m[1]);
    if (method === 'PUT') return updatePlant(request, env, m[1]);
    if (method === 'DELETE') return deletePlant(env, m[1]);
  }
  if ((m = path.match(/^\/api\/plants\/([\w-]+)\/checks$/)) && method === 'POST') return inBackground(ctx, addCheck(request, env, m[1], url));
  if ((m = path.match(/^\/api\/plants\/([\w-]+)\/merge$/)) && method === 'POST') return mergePlant(request, env, m[1]);
  if ((m = path.match(/^\/api\/plants\/([\w-]+)\/species$/)) && method === 'PUT') return setSpecies(request, env, m[1]);
  if ((m = path.match(/^\/api\/checks\/([\w-]+)\/retry$/)) && method === 'POST') return retryCheck(env, m[1]);
  if ((m = path.match(/^\/api\/checks\/([\w-]+)$/)) && method === 'DELETE') return deleteCheck(env, m[1]);
  if ((m = path.match(/^\/photos\/([\w.-]+)$/)) && method === 'GET') return servePhoto(env, m[1]);
  throw new HttpError(404, 'Not found');
}

// ---------- reading ----------

const plantOf = (row) => ({ ...row, care: JSON.parse(row.care), alternatives: JSON.parse(row.alternatives) });
const checkOf = (row) => ({ ...row, result: row.result && JSON.parse(row.result) });

// Each with its newest photo, when that was taken if it isn't read yet, and the newest result there is.
async function listPlants(env) {
  const { results } = await env.DB.prepare(`SELECT p.*,
      (SELECT photo FROM checks WHERE plant_id = p.id ORDER BY created_at DESC, id LIMIT 1) AS cover,
      (SELECT result FROM checks WHERE plant_id = p.id AND result IS NOT NULL ORDER BY created_at DESC, id LIMIT 1) AS result,
      (SELECT CASE WHEN result IS NULL THEN created_at END FROM checks WHERE plant_id = p.id ORDER BY created_at DESC, id LIMIT 1) AS unread_since
    FROM plants p ORDER BY p.name COLLATE NOCASE, p.id`).all();
  return json({ plants: results.map((row) => checkOf(plantOf(row))) });
}

async function requirePlant(env, id) {
  const row = await env.DB.prepare('SELECT * FROM plants WHERE id = ?').bind(id).first();
  if (!row) throw new HttpError(404, 'No such plant');
  return plantOf(row);
}

const findCheck = (env, id) => env.DB.prepare('SELECT * FROM checks WHERE id = ?').bind(id).first();

async function requireCheck(env, id) {
  const row = await findCheck(env, id);
  if (!row) throw new HttpError(404, 'No such photo');
  return checkOf(row);
}

async function getPlant(env, id, status = 200) {
  const plant = await requirePlant(env, id);
  const { results } = await env.DB.prepare('SELECT * FROM checks WHERE plant_id = ? ORDER BY created_at DESC, id').bind(id).all();
  return json({ plant: { ...plant, checks: results.map(checkOf) } }, status);
}

// ---------- photos ----------

// undefined when the model is down, over its daily limit or answers nonsense; its own answer may be null.
const attempt = (promise) => promise.catch((err) => {
  console.error('Reading the photo failed', err);
  return undefined;
});

// Saves the photo first and then reads it. waitUntil lets both finish when the person closes the app meanwhile.
// ?id is the check's id, chosen by the page: sending the same photo again never adds it twice.
function inBackground(ctx, work) {
  ctx.waitUntil(work.catch(() => {})); // the error itself goes to whoever is still there to see it
  return work;
}

function checkId(url) {
  const id = url.searchParams.get('id') ?? crypto.randomUUID();
  if (!/^[\w-]{8,64}$/.test(id)) throw new HttpError(400, 'Bad id');
  return id;
}

async function addPlant(request, env, url) {
  const check = checkId(url);
  const image = await readImage(request);
  const before = await findCheck(env, check);
  const id = before?.plant_id ?? crypto.randomUUID();
  if (!before) {
    const photo = await savePhoto(env, id, image);
    await env.DB.batch([
      env.DB.prepare('INSERT INTO plants (id, name) VALUES (?, ?)').bind(id, UNNAMED),
      insertCheck(env, check, id, photo),
    ]);
  }
  if (!before?.result && await readPhoto(env, id, check, image) === 'no-plant' && !url.searchParams.has('anyway')) {
    // The plant may have been merged into another one since, which must stay.
    const { plant_id: now } = await requireCheck(env, check);
    const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM checks WHERE plant_id = ?').bind(now).first();
    if (n > 1) await deleteCheck(env, check);
    else await deletePlant(env, now);
    throw new HttpError(422, NO_PLANT);
  }
  return getPlant(env, id, 201);
}

async function addCheck(request, env, id, url) {
  const check = checkId(url);
  await requirePlant(env, id);
  const image = await readImage(request);
  const before = await findCheck(env, check);
  if (before && before.plant_id !== id) throw new HttpError(400, 'Bad id');
  if (!before) await insertCheck(env, check, id, await savePhoto(env, id, image)).run();
  if (!before?.result && await readPhoto(env, id, check, image) === 'no-plant') {
    await deleteCheck(env, check);
    throw new HttpError(422, NO_PLANT);
  }
  return getPlant(env, id, 201);
}

// Reads a photo that couldn't be read when it was taken.
async function retryCheck(env, id) {
  const check = await requireCheck(env, id);
  const obj = await env.PHOTOS.get(check.photo);
  if (!obj) throw new HttpError(404, 'No such photo');
  const how = await readPhoto(env, check.plant_id, id, { data: await obj.arrayBuffer(), type: obj.httpMetadata.contentType });
  if (how === 'failed') throw new HttpError(503, AI_DOWN);
  if (how === 'no-plant') throw new HttpError(422, NO_PLANT);
  return getPlant(env, check.plant_id);
}

// Fills in a saved check, and what the plant is if that isn't known yet. Returns 'ok', 'failed' or 'no-plant'.
async function readPhoto(env, plantId, id, image) {
  const plant = await requirePlant(env, plantId);
  const found = await attempt(plant.species
    ? checkHealth(env, image, await known(env, plant)).then((health) => health && { health })
    : identify(env, image));
  if (!found) return found === null ? 'no-plant' : 'failed';
  await env.DB.batch([
    env.DB.prepare('UPDATE checks SET result = ? WHERE id = ?').bind(JSON.stringify(found.health), id),
    ...(found.plant ? [
      saveSpecies(env, plantId, found.plant),
      env.DB.prepare('UPDATE plants SET name = ? WHERE id = ? AND name = ?').bind(found.plant.species || UNNAMED, plantId, UNNAMED),
    ] : []),
  ]);
  return 'ok';
}

// Dead or alive, for any plant. Nothing is saved.
async function quickCheck(request, env) {
  const health = await attempt(checkHealth(env, await readImage(request)));
  if (health === undefined) throw new HttpError(503, AI_DOWN);
  if (health === null) throw new HttpError(422, NO_PLANT);
  return json({ result: health });
}

// What helps to judge a new photo.
async function known(env, plant) {
  const last = await env.DB.prepare('SELECT result, created_at FROM checks WHERE plant_id = ? AND result IS NOT NULL ORDER BY created_at DESC, id LIMIT 1')
    .bind(plant.id).first();
  const ago = (iso) => `${Math.max(0, Math.round((Date.now() - Date.parse(iso)) / DAY))} days ago`;
  return [
    plant.species && `Type: ${plant.species}`,
    plant.water_days && `Watered about every ${plant.water_days} days`,
    plant.watered_at && `Last watered ${ago(plant.watered_at)}`,
    last && `At the last photo, ${ago(last.created_at)}: ${JSON.parse(last.result).summary}`,
    plant.notes && `Owner's notes: ${plant.notes}`,
  ].filter(Boolean);
}

const insertCheck = (env, id, plantId, photo) =>
  env.DB.prepare('INSERT INTO checks (id, plant_id, photo) VALUES (?, ?, ?)').bind(id, plantId, photo);

async function deleteCheck(env, id) {
  const check = await requireCheck(env, id);
  await env.PHOTOS.delete(check.photo);
  await env.DB.prepare('DELETE FROM checks WHERE id = ?').bind(id).run();
  return getPlant(env, check.plant_id);
}

async function readImage(request) {
  const type = (request.headers.get('Content-Type') || '').split(';')[0].trim();
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(type)) throw new HttpError(415, 'Upload a JPEG, PNG or WebP image');
  const data = await request.arrayBuffer();
  if (!data.byteLength) throw new HttpError(400, 'Empty upload');
  if (data.byteLength > MAX_PHOTO_BYTES) throw new HttpError(413, 'Photo is larger than 10 MB');
  return { type, data };
}

async function savePhoto(env, plantId, { data, type }) {
  const key = `${plantId}-${crypto.randomUUID().slice(0, 8)}.${type.split('/')[1]}`;
  await env.PHOTOS.put(key, data, { httpMetadata: { contentType: type } });
  return key;
}

async function servePhoto(env, key) {
  const obj = await env.PHOTOS.get(key);
  if (!obj) throw new HttpError(404, 'No such photo');
  return new Response(obj.body, {
    headers: { 'Content-Type': obj.httpMetadata.contentType, 'Cache-Control': 'private, max-age=31536000, immutable', ETag: obj.httpEtag },
  });
}

// ---------- plants ----------

const saveSpecies = (env, id, p) =>
  env.DB.prepare('UPDATE plants SET species = ?, latin = ?, confidence = ?, alternatives = ?, care = ?, water_days = ? WHERE id = ?')
    .bind(p.species, p.latin, p.confidence, JSON.stringify(p.alternatives), JSON.stringify(p.care), p.water_days, id);

// The owner says what it is, so its care changes with it.
async function setSpecies(request, env, id) {
  const plant = await requirePlant(env, id);
  const species = text((await body(request)).species, 100);
  if (!species) throw new HttpError(400, 'species is required');
  const next = await attempt(careFor(env, species));
  if (!next) throw new HttpError(503, "Couldn't look up its care just now. Try again in a minute.");
  await env.DB.batch([
    saveSpecies(env, id, next),
    // A name the owner chose stays.
    env.DB.prepare('UPDATE plants SET name = ? WHERE id = ? AND name IN (?, ?)').bind(species, id, plant.species, UNNAMED),
  ]);
  return getPlant(env, id);
}

async function updatePlant(request, env, id) {
  const data = await body(request);
  const plant = await requirePlant(env, id);
  const name = data.name === undefined ? plant.name : text(data.name, 100);
  if (!name) throw new HttpError(400, 'name is required');
  const days = data.water_days === undefined ? plant.water_days : data.water_days;
  if (days !== null && !(Number.isInteger(days) && days >= 1 && days <= 90)) throw new HttpError(400, 'Days between waterings must be 1 to 90');
  let watered = plant.watered_at;
  if (data.watered_at === null) watered = null;
  else if (data.watered_at !== undefined) {
    const at = new Date(data.watered_at);
    if (Number.isNaN(at.getTime()) || at.getTime() > Date.now() + DAY) throw new HttpError(400, 'Not a date it could have been watered');
    watered = at.toISOString();
  }
  const archived = data.archived === undefined ? plant.archived_at : data.archived ? plant.archived_at ?? new Date().toISOString() : null;
  await env.DB.prepare('UPDATE plants SET name = ?, notes = ?, water_days = ?, watered_at = ?, archived_at = ? WHERE id = ?')
    .bind(name, data.notes === undefined ? plant.notes : text(data.notes, 1000), days, watered, archived, id).run();
  return getPlant(env, id);
}

// The same plant was added twice: its photos, notes and last watering go to the other one, which keeps its name,
// type and schedule. Only a type that isn't known yet is taken over.
async function mergePlant(request, env, id) {
  const into = text((await body(request)).into, 64);
  if (into === id) throw new HttpError(400, "Can't merge a plant into itself");
  const [from, to] = await Promise.all([requirePlant(env, id), requirePlant(env, into)]);
  const notes = [...new Set([to.notes, from.notes])].filter(Boolean).join('\n').slice(0, 1000);
  const watered = [to.watered_at, from.watered_at].filter(Boolean).sort().at(-1) ?? null;
  await env.DB.batch([
    env.DB.prepare('UPDATE plants SET notes = ?, watered_at = ? WHERE id = ?').bind(notes, watered, into),
    ...(!to.species && from.species ? [
      saveSpecies(env, into, from),
      env.DB.prepare('UPDATE plants SET name = ? WHERE id = ? AND name = ?').bind(from.name, into, UNNAMED),
    ] : []),
    env.DB.prepare('UPDATE checks SET plant_id = ? WHERE plant_id = ?').bind(into, id),
    env.DB.prepare('DELETE FROM plants WHERE id = ?').bind(id),
  ]);
  return getPlant(env, into);
}

async function deletePlant(env, id) {
  await requirePlant(env, id);
  const { results } = await env.DB.prepare('SELECT photo FROM checks WHERE plant_id = ?').bind(id).all();
  if (results.length) await env.PHOTOS.delete(results.map((r) => r.photo));
  await env.DB.batch([
    env.DB.prepare('DELETE FROM checks WHERE plant_id = ?').bind(id),
    env.DB.prepare('DELETE FROM plants WHERE id = ?').bind(id),
  ]);
  return json({ ok: true });
}

// ---------- helpers ----------

const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

async function body(request) {
  const data = await request.json().catch(() => null);
  if (!data || typeof data !== 'object') throw new HttpError(400, 'Expected JSON');
  return data;
}

const json = (data, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
