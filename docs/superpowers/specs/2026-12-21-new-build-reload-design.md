# Open screens take a new build: design

The owner agreed the approach on 2026-12-21: a build id on the event stream, a kiosk that reloads
itself when idle, a line in the web app and one reload when a chunk is missing. The details below were
not put to the owner. It adds to the PWA of the main spec (7.6) and to kiosks (4.16).

## Why

A kiosk screen is signed in once and left running, so nothing ever reloads it. A browser tab or an
installed app moves between pages without loading `index.html` again. Both keep the JavaScript they
started with until someone reloads them by hand, however many deploys happen meanwhile. After a change
to the API the old code can break without a word: on 2026-12-17 the decision log page broke after a
deploy because what it read had changed shape.

## Goals

- An open kiosk screen runs the new build within a minute or so of a deploy, without anyone touching it.
- An open tab or installed app learns that a new build is out and takes it at a moment that loses
  nothing.
- A page whose code is gone from the server loads the new build instead of showing an error.

## Non-goals

- No polling. The event stream every signed-in screen holds already reconnects after a deploy.
- The sign-in page and other screens without a stream learn nothing; they load a page of the new build
  when they sign in, and the reload below covers a missing chunk.

## The build id

- One value names a build of the web app. `pnpm build:web` takes it from `PB_COMMIT` when that is set
  (the image build, CI, the upgrade check), else from `git rev-parse --short=12 HEAD` with a time stamp
  added when the working tree has changes, else `local-` and a time stamp. The bundle carries it as
  `import.meta.env.VITE_PB_BUILD_ID`, and the build writes it into `dist/build-id.txt`.
- The server reads `build-id.txt` from the web build it serves. That is the build a reload would bring,
  so the two cannot disagree. A server with no web build, or a build without the file, announces `null`.
- The image build passes `PB_COMMIT` to the stage that builds the web app, and the Compose file passes
  `PB_COMMIT` from the environment as a build argument. A Portainer stack that builds from Git gets the
  commit only when its variables set `PB_COMMIT`. Without it the id is `local-` and the time of the
  build, which still changes with every build of a changed tree.

## The announcement

- On connect the event stream sends `{ "type": "build", "id": "<id>" | null }` to every principal, as
  its first message. A deploy restarts the server, every stream reconnects, and the new id comes with
  it. Chosen over a header on API responses: the stream already reconnects exactly when a deploy
  happens, and a header would need every response checked.

## What a screen does when the ids differ

The development server (`pnpm dev:web`) never compares: Vite brings new code there by itself. A
`null` id from the server says nothing either.

- **A kiosk touch screen** reloads once nobody has touched it for 30 seconds and no dialog is open. A
  dialog still open at that moment puts the reload off another 30 seconds. A screen saver that was up
  comes back up after the reload.
- **A display board** reloads at once.
- **The web app and the installed app** show a quiet line at the top of the page: "A new version of
  the app is available." and a Reload button. Nothing reloads by itself while a person works. The
  next move to another page (a change of path, not of a tab or filter on the same page) loads that page
  in full, so the person gets the new build on the way.
- A reload for a new build is made at most once per build id in ten minutes. A screen that reloads and
  still runs the old build, such as when the server could not be reached for that moment and the
  service worker answered with the kept page, does not reload again and again.

## A chunk that does not load

- A page whose code fails to load while it opens reloads once by itself (`RouteError`). A stamp in
  `sessionStorage` lets it do so at most once a minute; a second failure within that minute shows the
  error with its Reload button, as today. While the reload is on its way the page shows "Loading…"
  instead of the error. TanStack Router's own reload of a missing route chunk stays.
- `vite:preloadError` alone reloads nothing. It also fires when a link is only hovered and its page
  preloads, while the person may be typing in a form; reloading then lost the form and the click that
  followed. It counts as a new build instead: the quiet line shows, and the next move to another page
  loads it in full. A kiosk reloads as for a new build.

## The service worker

Nothing changes in it. Pages come from the network first and replace the kept shell; the kept one
serves only offline. `index.html` is served with `no-cache`, so the HTTP cache does not answer for it
either. Hashed assets of a new build have new names, so a kept asset of an old build never stands in
for a new one. A test pins this.

## Docs

`docs/user` says what a kiosk and an open tab do after an update (kiosk page, and the upgrade section
of the Compose page with the Portainer note about `PB_COMMIT`), in English and Ukrainian.
