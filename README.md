# Proof of Leaf

Houseplants from photos: what each one is, when to water it, how it is doing, and whether it is dead.

## What's in it

- **Camera**: a live camera with a target. Tap to shoot; what the target frames is kept. Without a live camera, the phone's own camera app opens.
- **In the background**: each photo shrinks into a toast in the corner while it is read, so you can go on. Once a photo has arrived it is saved, and it is read even if you close the app.
- **Add a plant**: take or choose a photo. The app names the type, says how to care for it and how often to water it, and judges its health. If it isn't sure of the type, the other candidates are one tap away. Picking or typing another type looks up its care again.
- **Add several**: the camera stays open, with one tap for each plant, or choose many photos at once. One photo makes one plant.
- **My plants**: the thirstiest first. **Watered** starts the count again. The schedule is a typical one for the type; change it, or the last watering, under **Edit**.
- **Check its health**: a new photo of a plant says whether it needs more or less water or sun, and what to do. The app tells the model the type, the last watering, the previous result and your notes. Every photo stays in the plant's history.
- **Dead or alive?**: for any plant, without saving anything. When it looks dead, it says how to make sure by hand. The photo can be added to the collection afterwards.
- **Merge, archive, delete**: at the bottom of a plant's page, or for several with **Select** on My plants. A merge keeps one plant's name, type and schedule and gives it the other's photos and notes. Archived plants keep everything and wait under My plants; restore them from there.
- **Installable PWA**: plants you opened before stay readable offline. Changes need a connection.

There are no watering notifications yet; [Honeydew](https://github.com/alexjpaz-incubator/honeydew/blob/main/src/push.js) has the code for them.

## Reading photos

`src/vision.js` uses `gemma-4-26b-a4b-it` on Workers AI, as the bag and tool apps do, so there is no key to set. It has one place to swap the model. All apps in the account share the daily free allowance. If the model is down or over it, a new photo is still saved, with a button to read it later.

The model can be wrong, above all about look-alike types and about plants that only look dead. Its answers are limited to known values in `cleanPlant` and `cleanHealth`.

## Stack

Cloudflare Workers, D1 (`proof-of-leaf`), R2 (`proof-of-leaf-photos`) and Workers AI. The front end is plain HTML, CSS and JS in `public/`, no build step. The PNG icons are drawn from `public/icons/icon.svg`.

## Run and deploy

`public/photos.js` has the queue and its toasts, `public/camera.js` the camera.

`npm install`, `npm run dev` (http://localhost:8787), `npm test`. Local dev has no Workers AI; tests use a stand-in (`test/worker.js`).

A merge to `main` deploys it (`.github/workflows/app.yml`). Cloudflare Access is the only sign-in: without it anyone with the address could read and change everything.
