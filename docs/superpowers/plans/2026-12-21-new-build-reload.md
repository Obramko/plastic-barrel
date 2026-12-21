# Open screens take a new build: plan

Spec: `docs/superpowers/specs/2026-12-21-new-build-reload-design.md`. Each task starts with its failing test.

1. **Build id in the web build.** `packages/web/vite-plugins/build-id.ts`: `resolveBuildId(env, git, now)`
   and a plugin that defines `import.meta.env.VITE_PB_BUILD_ID` and emits `build-id.txt`. Tests for the
   order of sources. Dockerfile: `ARG PB_COMMIT` in the build stage; Compose: `build.args.PB_COMMIT`.
2. **Server reads it.** `packages/api/src/web-build.ts`: `readWebBuildId(dist)`; `main.ts` passes it to
   the app, the app to `registerEvents`. Test: the first message of a stream is `build` with the id,
   `null` without one. `docs/api/events.md` gets the row.
3. **Web: the id and the server's id.** `packages/web/src/app/build.ts`: `BUILD_ID`, a store of the
   server's id that `useEvents` fills, `useNewBuild()`, and `reloadForBuild()` with its guard.
4. **Chunk reload.** In `build.ts`: the minute stamp, `RouteError` reloading once and showing
   "Loading…" meanwhile; `vite:preloadError` in `main.tsx` marks the build stale.
5. **Web line and route change.** `NewVersionLine` in the shell; a router subscription that loads the
   next path in full while a new build is out.
6. **Kiosk.** `useReloadWhenIdle` for the touch frame (30 s, no dialog), the board at once; the screen
   saver survives the reload.
7. **Service worker test**, user docs in both languages, render and review, simulated deploy.
