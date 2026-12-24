import { api, esc, toast } from './util.js';
import { openCamera } from './camera.js';
import { queueBulk, queuePhoto, removeJob, send, setupPhotos, tray } from './photos.js';
import { NEEDS, STATES, byThirst, stillReading, watering, wateredToday } from './plants.js';

const $ = (id) => document.getElementById(id);
const app = $('app');
let plant = null; // the one on screen
let listed = []; // or the list on screen
let archivedCount = 0;
let selected = null; // ids of the plants ticked in the list, or null when not selecting

const ago = (iso) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const photo = (key) => `/photos/${encodeURIComponent(key)}`;
const badge = (result) => (result ? `<span class="badge ${STATES[result.state].tone}">${STATES[result.state].short}</span>` : '');

// ---------- pages ----------

let again = null;
// A photo from before the page was loaded has no toast, so look again until it is read.
const lookAgain = () => { again = setTimeout(() => { if (!document.querySelector('dialog[open]')) render(); else lookAgain(); }, 4000); };

async function render() {
  const id = location.pathname.match(/^\/p\/([\w-]+)$/)?.[1];
  clearTimeout(again);
  if (id) { $('bar').hidden = $('selection').hidden = true; }
  try {
    if (id) showPlant((await api(`/api/plants/${id}`)).plant);
    else showHome((await api('/api/plants')).plants);
  } catch (e) {
    plant = null;
    app.innerHTML = `<p class="center">${esc(e.message)}</p><p class="center"><a class="btn" href="/" data-link>All plants</a></p>`;
  }
}

function go(path, { replace = false } = {}) {
  selected = null;
  history[replace ? 'replaceState' : 'pushState'](null, '', path);
  scrollTo(0, 0);
  return render();
}

// Both lists: the plants, and at /archived those put away.
function showHome(all) {
  plant = null;
  const archive = location.pathname === '/archived';
  listed = all.filter((p) => !!p.archived_at === archive);
  archivedCount = all.length - listed.length;
  if (all.some((p) => stillReading(p.unread_since))) lookAgain();
  if (selected) for (const id of selected) if (!listed.some((p) => p.id === id)) selected.delete(id);
  drawList();
}

function drawList() {
  const archive = location.pathname === '/archived';
  document.title = archive ? 'Archived plants · Proof of Leaf' : 'Proof of Leaf';
  if (!listed.length) selected = null;
  forgetTap(); // the second tap must not delete more than the first one was about
  $('bar').hidden = !!selected || archive;
  $('selection').hidden = !selected;
  if (selected) {
    const show = { '[data-merge]': !archive, '[data-archive=true]': !archive, '[data-archive=false]': archive };
    for (const [button, shown] of Object.entries(show)) $('selection').querySelector(button).hidden = !shown;
    for (const button of $('selection').children) button.disabled = selected.size < (button.matches('[data-merge]') ? 2 : 1);
  }
  const toArchive = !archive && archivedCount ? `<p class="center"><a class="link" href="/archived" data-link>Archived plants (${archivedCount})</a></p>` : '';
  if (!listed.length && !archive) {
    app.innerHTML = `<div class="empty"><img src="/icons/icon.svg" alt="" width="96" height="96">
      <h1>Proof of Leaf</h1>
      <p>Photograph a houseplant to find out what it is, how often to water it and how it's doing.</p>
      <button type="button" class="btn" data-photo="bulk">Add several at once</button></div>${toArchive}`;
    return;
  }
  const thirsty = listed.filter((p) => watering(p).due).length;
  const status = selected ? (selected.size ? `${selected.size} selected` : 'Tap the plants you want')
    : archive ? (listed.length ? 'Put away, with all their photos' : 'Nothing is archived')
      : thirsty ? `${thirsty} of ${listed.length} may need water today` : 'Nobody needs water today';
  app.innerHTML = `${archive ? '<header class="top"><a class="link" href="/" data-link>‹ All plants</a></header>' : ''}
    <div class="title"><h1>${archive ? 'Archived' : 'My plants'}</h1><div class="actions">
      ${listed.length ? `<button type="button" class="btn small" data-select>${selected ? 'Cancel' : 'Select'}</button>` : ''}
      ${selected || archive ? '' : '<button type="button" class="btn small" data-photo="bulk">Add several</button>'}</div></div>
    <p class="muted" role="status">${status}</p>
    <ul class="plants">${byThirst(listed).map(card).join('')}</ul>${selected ? '' : toArchive}`;
}

const picture = (p) => (p.cover ? `<img src="${photo(p.cover)}" alt="" loading="lazy">` : '<span class="no-photo"></span>');

function card(p) {
  const w = watering(p);
  const about = `${picture(p)}<span class="card-text"><strong>${esc(p.name)}</strong>
      <span class="${w.due ? 'thirsty' : 'muted'}">${stillReading(p.unread_since) ? 'Reading its photo…' : p.archived_at ? `Since ${ago(p.archived_at)}` : w.text}</span>
      ${badge(p.result)}</span>`;
  if (selected) return `<li class="card"><button type="button" class="pick" data-pick="${p.id}" aria-pressed="${selected.has(p.id)}">${about}<span class="tick" aria-hidden="true">✓</span></button></li>`;
  return `<li class="card"><a href="/p/${p.id}" data-link>${about}</a>
    ${w.due ? `<button type="button" class="btn small" data-water="${p.id}" aria-label="Watered ${esc(p.name)}">Watered</button>` : ''}
  </li>`;
}

function showPlant(p) {
  plant = p;
  // The list has the newest result on the plant itself; the same here, so that watering() works on both.
  p.result = p.checks.find((c) => c.result)?.result ?? null;
  const [latest] = p.checks;
  const w = watering(p);
  document.title = `${p.name} · Proof of Leaf`;
  app.innerHTML = `
    <header class="top"><a class="link" href="/" data-link>‹ All plants</a><button type="button" class="link" data-edit>Edit</button></header>
    ${latest ? `<img class="hero" src="${photo(latest.photo)}" alt="${esc(p.name)}, ${ago(latest.created_at)}">` : ''}
    <h1>${esc(p.name)}</h1>
    ${p.species ? `<p class="muted">${esc([p.species !== p.name && p.species, p.latin].filter(Boolean).join(', '))}</p>` : ''}
    ${guess(p)}
    ${p.archived_at ? `<section class="panel water"><div><strong>Archived</strong><span class="muted">Since ${ago(p.archived_at)}</span></div>
      <button type="button" class="btn primary" data-archive="false">Restore</button></section>` : `<section class="panel water">
      <div><strong class="${w.due ? 'thirsty' : ''}">${w.text}</strong>
        <span class="muted">${[p.water_days && `Every ${p.water_days === 1 ? 'day' : `${p.water_days} days`}`, p.watered_at ? `last on ${ago(p.watered_at)}` : 'never recorded'].filter(Boolean).join(', ')}</span></div>
      <button type="button" class="btn${wateredToday(p) ? '' : ' primary'}" data-water="${p.id}" ${wateredToday(p) ? 'disabled' : ''}>${wateredToday(p) ? 'Watered today' : 'Watered'}</button>
    </section>`}
    ${latest ? health(latest) : ''}
    <button type="button" class="btn primary wide" data-photo="check">Check its health with a photo</button>
    ${p.notes ? `<h2>Notes</h2><p class="notes">${esc(p.notes)}</p>` : ''}
    ${care(p)}
    ${p.checks.length ? `<h2>Photos</h2><ul class="history">${p.checks.map((c) => `<li>
      <a href="${photo(c.photo)}" target="_blank" rel="noopener"><img src="${photo(c.photo)}" alt="Photo from ${ago(c.created_at)}" loading="lazy"></a>
      <div><strong>${ago(c.created_at)}</strong> ${badge(c.result)}<p>${esc(c.result?.summary ?? 'Not read yet')}</p></div>
      <button type="button" class="link danger" data-delete-check="${c.id}" aria-label="Delete the photo from ${ago(c.created_at)}">Delete</button></li>`).join('')}</ul>` : ''}
    <h2>Manage</h2>
    <div class="manage">${p.archived_at ? '' : `<button type="button" class="btn" data-merge>Merge with another plant</button>
      <button type="button" class="btn" data-archive="true">Archive</button>`}
      <button type="button" class="btn danger" data-delete-plants>Delete</button></div>`;
}

// When the type is a guess, the other candidates are one tap away.
function guess(p) {
  if (!p.species || !p.confidence || (p.confidence === 'high' && !p.alternatives.length)) return '';
  return `<div class="guess"><p class="muted">${p.confidence === 'high' ? 'Not this one?' : "I'm not certain about the type. Is it one of these?"}</p>
    ${p.alternatives.map((a) => `<button type="button" class="btn small" data-species="${esc(a)}">${esc(a)}</button>`).join('')}
    <button type="button" class="btn small" data-edit>Something else</button></div>`;
}

function health(check) {
  const { result } = check;
  if (!result && stillReading(check.created_at)) {
    lookAgain();
    return '<section class="panel"><span class="spinner"></span>Reading the photo…</section>';
  }
  if (!result) {
    return `<section class="panel"><p>The photo is saved, but it couldn't be read yet.</p>
      <button type="button" class="btn" data-retry="${check.id}">Read it now</button></section>`;
  }
  return `<section class="panel">${verdict(result)}<p class="muted fine">From the photo on ${ago(check.created_at)}</p></section>`;
}

function verdict(r) {
  const need = (kind) => `<li class="${{ ok: 'good', unclear: 'unknown' }[r[kind]] ?? 'warn'}">${NEEDS[kind][r[kind]]}</li>`;
  return `<h2 class="verdict ${STATES[r.state].tone}">${STATES[r.state].title}</h2>
    <p>${esc(r.summary)}</p>
    ${r.state === 'dead' ? '' : `<ul class="needs">${need('water')}${need('light')}</ul>`}
    ${r.actions.length ? `<h3>What to do</h3><ol>${r.actions.map((a) => `<li>${esc(a)}</li>`).join('')}</ol>` : ''}
    ${r.seen ? `<details><summary>What it saw</summary><p>${esc(r.seen)}</p></details>` : ''}
    ${r.confidence === 'high' ? '' : '<p class="muted fine">This is a guess from one photo. A closer or brighter one may help.</p>'}`;
}

function care(p) {
  const titles = { water: 'Water', light: 'Light', humidity: 'Air', soil: 'Soil and pot', feeding: 'Feeding', tip: 'Watch out for' };
  const lines = Object.entries(titles).filter(([k]) => p.care[k]);
  return lines.length ? `<h2>How to care for it</h2><dl class="care">${lines.map(([k, title]) => `<dt>${title}</dt><dd>${esc(p.care[k])}</dd>`).join('')}</dl>` : '';
}

// ---------- photos ----------

const PURPOSES = {
  add: { title: 'Add a plant', hint: 'Fit the whole plant in the frame, then tap' },
  bulk: { title: 'Add several plants', hint: 'One tap for each plant' },
  quick: { title: 'Dead or alive?', hint: 'Show the stems and the soil, then tap' },
  check: { title: 'Check its health', hint: 'Show the leaves and the soil, then tap' },
};
let asked = null; // what the next photo is for: [what, plantId]
let opening = false;

async function askForPhoto(what) {
  if (opening) return;
  opening = true;
  asked = [what, plant?.id];
  $('from-gallery').multiple = what === 'add' || what === 'bulk';
  for (const id of ['camera-gallery', 'source-gallery']) $(id).textContent = $('from-gallery').multiple ? 'Choose photos' : 'Choose a photo';
  try {
    const shot = await openCamera(PURPOSES[what].hint, tray, what === 'bulk' ? (photo) => queueBulk([photo]) : null);
    if (shot === 'gallery') $('from-gallery').click();
    else if (shot) takePhotos([shot]);
  } catch { // no live camera, or it is blocked
    $('source-title').textContent = PURPOSES[what].title;
    $('source-hint').textContent = PURPOSES[what].hint.replace(', then tap', '');
    $('source').showModal();
  } finally { opening = false; }
}

// Several at once are several plants.
function takePhotos(blobs) {
  const [what, plantId] = asked;
  if (what === 'bulk' || blobs.length > 1) queueBulk(blobs);
  else queuePhoto(what, blobs[0], plantId);
}

for (const id of ['from-camera', 'from-gallery']) {
  $(id).addEventListener('change', (e) => {
    const files = [...e.target.files];
    e.target.value = ''; // so that the same photo can be chosen again
    $('source').close();
    if (files.length) takePhotos(files);
  });
}

setupPhotos({
  done(job) {
    // Show what is new, unless the person is in the middle of something.
    if (job.plant && !document.querySelector('dialog[open]') && (!plant || plant.id === job.plant.id)) render();
  },
  home: () => go('/'),
  open(job) {
    if (job.status === 'done' && job.plant) {
      removeJob(job);
      go(`/p/${job.plant.id}`);
    } else showResult(job);
  },
});

// A quick check, or a photo without a plant.
function showResult(job) {
  const dialog = $('result');
  const found = job.status === 'done';
  dialog.innerHTML = `<img class="hero" src="${job.url}" alt="Your photo">${found ? verdict(job.result) : `<p>${esc(job.error)}.</p>`}`;
  const button = (text, action, kind = '') => {
    const b = Object.assign(document.createElement('button'), { type: 'button', className: `btn ${kind}`, textContent: text });
    b.addEventListener('click', () => { dialog.close(); action(); });
    dialog.append(b);
  };
  const remove = () => removeJob(job);
  if (found) button('Add it to my plants', () => { queuePhoto('add', job.blob); remove(); }, 'primary');
  else {
    button('Take another', () => { remove(); askForPhoto(job.what); }, 'primary');
    if (job.what === 'add') button('Add it anyway', () => send(job, true));
  }
  button('Done', remove);
  dialog.showModal();
}

// ---------- changes ----------

const save = async (path, method, json) => showPlant((await api(path, { method, json })).plant);

async function water(id) {
  await api(`/api/plants/${id}`, { method: 'PUT', json: { watered_at: new Date().toISOString() } });
  await render();
  toast('Watered');
}

function edit() {
  const dialog = $('edit');
  const watered = plant.watered_at ? new Date(plant.watered_at) : null;
  const day = (d) => [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
  dialog.innerHTML = `<form><h2>Edit</h2>
    <label>Name<input name="name" value="${esc(plant.name)}" maxlength="100" required></label>
    <label>Type of plant<input name="species" value="${esc(plant.species)}" maxlength="100"></label>
    <p class="muted fine">Changing the type looks up its care again.</p>
    <label>Days between waterings<input name="water_days" type="number" inputmode="numeric" min="1" max="90" value="${plant.water_days ?? ''}"></label>
    <label>Last watered<input name="watered" type="date" max="${day(new Date())}" value="${watered ? day(watered) : ''}"></label>
    <label>Notes<textarea name="notes" maxlength="1000" placeholder="Where it stands, when you repotted it…">${esc(plant.notes)}</textarea></label>
    <button class="btn primary">Save</button>
    <button type="button" class="btn" data-close>Cancel</button></form>`;
  const form = dialog.querySelector('form');
  const { id, species, water_days: days } = plant;
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const f = form.elements;
    const type = f.species.value.trim();
    const typed = f.water_days.value ? Number(f.water_days.value) : null;
    const json = { name: f.name.value, notes: f.notes.value };
    if (f.watered.value !== (watered ? day(watered) : '')) json.watered_at = f.watered.value ? new Date(`${f.watered.value}T12:00`).toISOString() : null;
    if (typed !== days) json.water_days = typed;
    working(e.submitter, async () => {
      // The type first: it brings its own days between waterings, which a number typed here replaces.
      if (type && type !== species) await api(`/api/plants/${id}/species`, { method: 'PUT', json: { species: type } });
      // A name left as it was may have just followed the type.
      if (json.name === plant.name) delete json.name;
      await save(`/api/plants/${id}`, 'PUT', json);
      dialog.close();
    });
  });
  dialog.showModal();
}

// ---------- merge, archive, delete: the plant on screen, or the ticked ones ----------

const chosen = () => (plant ? [plant.id] : [...selected]);
const plants = (n) => `${n} plant${n === 1 ? '' : 's'}`;

// Does it for each, and then shows what is left, also when one of them failed.
async function forEach(ids, done, action) {
  const alone = !!plant;
  try {
    for (const id of ids) await action(id);
    toast(`${plants(ids.length)} ${done}`);
    if (alone && done === 'deleted') history.replaceState(null, '', '/');
  } finally {
    selected = null;
    await render();
  }
}

const archivePlants = (ids, archived) => forEach(ids, archived ? 'archived' : 'restored', (id) => api(`/api/plants/${id}`, { method: 'PUT', json: { archived } }));
const deletePlants = (ids) => forEach(ids, 'deleted', (id) => api(`/api/plants/${id}`, { method: 'DELETE' }));

// Which one stays? From a plant's page, any other plant; from the list, one of the ticked ones.
async function mergeSheet() {
  const [from, keepers] = plant
    ? [[plant.id], (await api('/api/plants')).plants.filter((p) => p.id !== plant.id && !p.archived_at)]
    : [chosen(), listed.filter((p) => selected.has(p.id))];
  if (!keepers.length) throw new Error('There is no other plant to merge with');
  const dialog = $('merge');
  dialog.innerHTML = `<h2 id="merge-title">${plant ? `Merge ${esc(plant.name)} into which plant?` : 'Which one do you want to keep?'}</h2>
    <p class="muted">It keeps its name, type and schedule, and gets the photos and notes of ${plant ? 'this one' : 'the others'}. This can't be undone.</p>
    <ul class="plants">${byThirst(keepers).map((p) => `<li class="card"><button type="button" class="pick" data-keep="${p.id}">${picture(p)}<span class="card-text"><strong>${esc(p.name)}</strong><span class="muted">Added ${ago(p.created_at)}</span>${badge(p.result)}</span></button></li>`).join('')}</ul>
    <button type="button" class="link" data-close>Cancel</button>`;
  dialog.onclick = (e) => {
    const button = e.target.closest('[data-keep]');
    if (!button) return;
    working(button, async () => {
      const into = button.dataset.keep;
      for (const id of from) if (id !== into) await api(`/api/plants/${id}/merge`, { method: 'POST', json: { into } });
      dialog.close();
      toast('Merged');
      await go(`/p/${into}`, { replace: !!plant });
    });
  };
  dialog.showModal();
}

async function working(button, action) {
  button.disabled = true;
  try { await action(); } catch (e) { toast(e.message); }
  button.disabled = false;
}

// ---------- events ----------

document.addEventListener('click', (e) => {
  const on = (selector) => e.target.closest(selector);
  let el;
  if ((el = on('a[data-link]')) && !e.metaKey && !e.ctrlKey) { e.preventDefault(); go(el.pathname); }
  else if ((el = on('[data-photo]'))) askForPhoto(el.dataset.photo);
  else if ((el = on('[data-source]'))) $(el.dataset.source).click();
  else if ((el = on('[data-close]'))) el.closest('dialog').close();
  else if ((el = on('[data-water]'))) working(el, () => water(el.dataset.water));
  else if (on('[data-edit]')) edit();
  else if ((el = on('[data-species]'))) working(el, () => save(`/api/plants/${plant.id}/species`, 'PUT', { species: el.dataset.species }));
  else if ((el = on('[data-retry]'))) working(el, () => save(`/api/checks/${el.dataset.retry}/retry`, 'POST'));
  else if ((el = on('[data-delete-check]'))) confirmTap(el, () => save(`/api/checks/${el.dataset.deleteCheck}`, 'DELETE'));
  else if (on('[data-select]')) { selected = selected ? null : new Set(); drawList(); }
  else if ((el = on('[data-pick]'))) {
    const id = el.dataset.pick;
    if (!selected.delete(id)) selected.add(id);
    drawList();
    document.querySelector(`[data-pick="${id}"]`).focus({ preventScroll: true });
  } else if ((el = on('[data-merge]'))) working(el, mergeSheet);
  else if ((el = on('[data-archive]'))) working(el, () => archivePlants(chosen(), el.dataset.archive === 'true'));
  else if ((el = on('[data-delete-plants]'))) confirmTap(el, () => deletePlants(chosen()));
});

// Deleting takes a second tap on the same button.
let sure = null; // { button, label, timer } between the two taps
function forgetTap() {
  if (!sure) return;
  clearTimeout(sure.timer);
  sure.button.textContent = sure.label;
  sure = null;
}
function confirmTap(button, action) {
  const again = sure?.button === button;
  forgetTap();
  if (again) { working(button, action); return; }
  sure = { button, label: button.textContent, timer: setTimeout(forgetTap, 4000) };
  button.textContent = 'Tap again to delete';
}

const showOnline = () => { $('offline').hidden = navigator.onLine; };
addEventListener('online', showOnline);
addEventListener('offline', showOnline);
addEventListener('popstate', () => {
  selected = null;
  document.querySelectorAll('dialog[open]').forEach((d) => d.close()); render(); });
// Days pass while the app sits in the background. Not while a dialog is open, which may hold a photo or half an edit.
document.addEventListener('visibilitychange', () => { if (!document.hidden && !document.querySelector('dialog[open]')) render(); });

showOnline();
render();
navigator.serviceWorker?.register('/sw.js');
