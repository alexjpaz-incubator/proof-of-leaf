// The live camera: a target to aim at, and tap to shoot.

const EDGE = 1280; // long edge of a photo
const MARGIN = 0.06; // how much around the target is kept, as a part of its size

// What the target frames, and a little around it.
function grab(video, target) {
  const box = video.getBoundingClientRect();
  const scale = Math.max(box.width / video.videoWidth, box.height / video.videoHeight); // object-fit: cover
  // offsetWidth leaves out the target's pulsing.
  const w = Math.min(box.width, target.offsetWidth * (1 + 2 * MARGIN)) / scale;
  const h = Math.min(box.height, target.offsetHeight * (1 + 2 * MARGIN)) / scale;
  const canvas = document.createElement('canvas');
  const shrink = Math.min(1, EDGE / Math.max(w, h));
  canvas.width = Math.round(w * shrink);
  canvas.height = Math.round(h * shrink);
  canvas.getContext('2d').drawImage(video, (video.videoWidth - w) / 2, (video.videoHeight - h) / 2, w, h, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88));
}

// Resolves to a photo, 'gallery' to choose one instead, or null when closed. With onShot, the camera stays
// open for one photo after another until Done, and each goes to onShot.
// Throws if there is no camera or it is blocked. tray stays in view, and can be tapped, over the camera.
export async function openCamera(hint, tray, onShot = null) {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1440 } },
  });
  const dialog = document.getElementById('camera');
  const video = document.getElementById('camera-video');
  const events = new AbortController();
  const { signal } = events;
  const on = (el, type, fn) => el.addEventListener(type, fn, { signal });
  const target = dialog.querySelector('.target');
  const status = document.getElementById('camera-status');
  const done = document.getElementById('camera-done');
  let shots = 0;
  const showShots = () => {
    done.textContent = shots ? `Done (${shots})` : 'Done';
    status.textContent = shots ? 'Got it. Next plant' : hint;
  };
  let result = null;
  const finish = (r) => { result = r; dialog.close(); };

  const closed = new Promise((resolve) => on(dialog, 'close', resolve));
  on(document.getElementById('camera-tap'), 'click', async () => {
    if (!video.videoWidth) return;
    const photo = await grab(video, target);
    if (!photo || !dialog.open) return;
    if (!onShot) return finish(photo);
    onShot(photo);
    shots++;
    showShots();
    navigator.vibrate?.(60);
    target.classList.add('hit');
    setTimeout(() => target.classList.remove('hit'), 500);
  });
  on(document.getElementById('camera-gallery'), 'click', () => finish('gallery'));
  for (const el of [done, document.getElementById('camera-close')]) on(el, 'click', () => finish(null));
  on(document, 'visibilitychange', () => { if (document.hidden) dialog.close(); });

  done.hidden = !onShot;
  showShots();
  video.srcObject = stream;
  dialog.append(tray);
  dialog.showModal();
  video.play().catch(() => {});
  await closed;
  events.abort();
  for (const track of stream.getTracks()) track.stop();
  video.srcObject = null;
  document.body.append(tray);
  return result;
}
