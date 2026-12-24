// Photos being read in the background. Each one shrinks into the lower corner, where a toast shows how it
// is going and then opens what it led to.
import { STATES } from './plants.js';
import { api, downscale, esc } from './util.js';

const SHOW_SECONDS = 15; // how long a finished toast stays; a failed one stays until it is dealt with
const AT_ONCE = 3; // photos sent at the same time
const BUSY = { add: 'Finding out what it is…', check: 'Looking it over…', quick: 'Looking for signs of life…' };

export const tray = document.getElementById('photo-queue');
const jobs = new Map(); // job -> its toast, or null for a bulk photo while all is well
let batch = null; // the bulk photos under way or just finished: { jobs, el }
let onDone, onOpen, onHome, timer;

const isBusy = (job) => job.status === 'waiting' || job.status === 'working';

// done(job): a photo was read. open(job): its toast was tapped, whether it worked or there was no plant in it.
// home(): the toast of a finished bulk add was tapped.
export function setupPhotos({ done, open, home }) {
  onHome = home;
  onDone = done;
  onOpen = open;
  // Closing the page now could lose a photo.
  addEventListener('beforeunload', (e) => { if ([...jobs.keys()].some((j) => isBusy(j) || j.status === 'failed')) e.preventDefault(); });
}

// what: add, check (with plantId) or quick. blob: a photo of any size; it is scaled down before it is sent.
// The id lets the server recognize a photo that is sent again after the connection broke.
const newJob = (what, blob, plantId) => ({ what, blob, plantId, id: crypto.randomUUID(), url: URL.createObjectURL(blob) });

export function queuePhoto(what, blob, plantId) {
  const job = newJob(what, blob, plantId);
  addToast(job);
  fly(job.url, jobs.get(job).querySelector('.thumb'));
  send(job);
}

// Many plants, one photo each. They share one toast; only a photo that needs attention gets its own.
export function queueBulk(blobs) {
  if (!batch?.jobs.some(isBusy)) {
    if (batch) removeBatch();
    batch = { jobs: [], el: makeToast() };
    const { el } = batch;
    el.querySelector('.open').addEventListener('click', () => {
      if (el.classList.contains('done')) { tray.closest('dialog')?.close(); removeBatch(); onHome(); }
    });
    el.querySelector('.close').addEventListener('click', removeBatch);
    tray.prepend(el);
  }
  const added = blobs.map((blob) => Object.assign(newJob('add', blob), { batch }));
  batch.jobs.push(...added);
  batch.el.querySelector('img').src = added.at(-1).url;
  for (const job of added) { jobs.set(job, null); job.status = 'waiting'; }
  added.forEach((job) => send(job));
}

function removeBatch() {
  for (const job of batch.jobs) if (job.status === 'done') removeJob(job);
  batch.el.remove();
  batch = null;
}

function makeToast(url = '') {
  const el = document.createElement('div');
  el.className = 'photo-toast';
  el.innerHTML = `<button type="button" class="open"><span class="thumb"><img src="${url}" alt=""><span class="busy"><span class="spinner"></span></span></span><span class="text"></span></button>
    <button type="button" class="close" aria-label="Dismiss">✕</button>`;
  return el;
}

function addToast(job) {
  const el = makeToast(job.url);
  el.querySelector('.open').addEventListener('click', () => {
    if (job.status === 'failed') send(job);
    else if (!isBusy(job)) {
      tray.closest('dialog')?.close(); // the camera, when it is open for the next photo
      onOpen(job);
    }
  });
  el.querySelector('.close').addEventListener('click', () => removeJob(job));
  jobs.set(job, el);
  tray.prepend(el); // the newest is nearest the corner
}

export function removeJob(job) {
  jobs.get(job)?.remove();
  jobs.delete(job);
  URL.revokeObjectURL(job.url);
}

// anyway: keep the plant even though none was seen in the photo.
export async function send(job, anyway = false) {
  job.status = 'waiting';
  draw(job);
  while ([...jobs.keys()].filter((j) => j.status === 'working').length >= AT_ONCE) await new Promise((r) => setTimeout(r, 200));
  job.status = 'working';
  const path = { add: `/api/plants?id=${job.id}${anyway ? '&anyway' : ''}`, check: `/api/plants/${job.plantId}/checks?id=${job.id}`, quick: '/api/quick-check' }[job.what];
  try {
    if (!job.scaled) { job.blob = await downscale(job.blob, 1280); job.scaled = true; }
    const { plant, result } = await api(path, { method: 'POST', body: job.blob, headers: { 'Content-Type': job.blob.type } });
    job.plant = plant;
    job.result = plant ? plant.checks.find((c) => c.id === job.id)?.result : result;
    job.status = 'done';
  } catch (e) {
    job.error = e.message;
    job.status = e.status === 422 ? 'no-plant' : 'failed';
  }
  draw(job);
  if (job.status === 'done') onDone(job);
}

function content(job) {
  if (isBusy(job)) return [BUSY[job.what]];
  if (job.status === 'failed') return ['Not sent. Tap to try again', job.error];
  if (job.status === 'no-plant') return ['No plant found', 'Tap to see the photo'];
  const state = job.result ? STATES[job.result.state].title : "Saved, but couldn't be read yet";
  return job.what === 'quick' ? [state, 'Tap to see why'] : [job.plant.name, state];
}

function draw(job) {
  if (!jobs.has(job)) return; // dismissed
  const problem = job.status === 'failed' || job.status === 'no-plant';
  if (job.batch) {
    if (job.batch === batch) drawBatch();
    if (problem && !jobs.get(job)) addToast(job);
  }
  if (jobs.get(job)) fill(jobs.get(job), content(job), { busy: isBusy(job), done: job.status === 'done', problem });
}

function drawBatch() {
  const all = batch.jobs.length;
  const read = batch.jobs.filter((j) => !isBusy(j)).length;
  const added = batch.jobs.filter((j) => j.status === 'done').length;
  const busy = read < all;
  fill(batch.el, busy ? [`Reading ${all} plant${all === 1 ? '' : 's'}…`, `${read} done`] : [`${added} plant${added === 1 ? '' : 's'} added`, added && 'Tap to see them'], { busy, done: !busy });
}

function fill(el, [title, sub], { busy, done, problem = false }) {
  el.classList.toggle('done', done);
  el.classList.toggle('failed', problem);
  el.querySelector('.busy').hidden = !busy;
  el.querySelector('.close').hidden = busy;
  el.querySelector('.open').setAttribute('aria-disabled', busy);
  el.querySelector('.text').innerHTML = `<strong>${esc(title)}</strong>${sub ? `<span class="sub">${esc(sub)}</span>` : ''}`;
  timer ??= setInterval(tick, 1000);
}

// Finished toasts only count down while they can be seen. A quick check is kept nowhere else, so it stays.
function tick() {
  const counting = [...jobs.keys()].filter((j) => j.status === 'done' && j.what !== 'quick' && jobs.get(j));
  const batchDone = batch?.el.classList.contains('done');
  if (!counting.length && !batchDone) { clearInterval(timer); timer = null; return; }
  const dialog = document.querySelector('dialog[open]');
  if (document.hidden || (dialog && !dialog.contains(tray))) return;
  for (const job of counting) {
    job.shown = (job.shown ?? 0) + 1;
    if (job.shown >= SHOW_SECONDS) removeJob(job);
  }
  if (batchDone) {
    batch.shown = (batch.shown ?? 0) + 1;
    if (batch.shown >= SHOW_SECONDS) removeBatch();
  }
}

// The photo shrinks from the middle of the screen to its thumbnail.
async function fly(url, thumb) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const img = Object.assign(document.createElement('img'), { className: 'photo-fly', src: url, alt: '' });
  const side = Math.min(innerWidth, innerHeight);
  img.style.cssText = `width:${side}px;height:${side}px;left:${(innerWidth - side) / 2}px;top:${(innerHeight - side) / 2}px`;
  document.body.append(img);
  thumb.style.visibility = 'hidden';
  try {
    await img.decode();
    const from = img.getBoundingClientRect();
    const to = thumb.getBoundingClientRect();
    await img.animate([
      { transform: 'none' },
      { transform: `translate(${to.left - from.left}px, ${to.top - from.top}px) scale(${to.width / side})` },
    ], { duration: 550, easing: 'cubic-bezier(.5, 0, .2, 1)', fill: 'forwards' }).finished;
  } catch { /* a photo this browser can't show is still sent */ }
  thumb.style.visibility = '';
  img.remove();
}
