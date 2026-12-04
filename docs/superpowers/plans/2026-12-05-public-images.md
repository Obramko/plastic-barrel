# Public images, versions and release notes (P32)

Release plan `2026-11-29-public-release.md`, P32; spec `2026-11-29-public-release-design.md` section 10;
main spec 9.5 and ADR 0009 (release-please over Conventional Commits).

**Goal:** a stranger installs a farm from published images without the code; every release has a version,
release notes and a `CHANGELOG.md` made from commit messages.

**Constraint:** the live farm's Portainer stack builds its images from the repository's
`docker-compose.yml` with its own `PB_IMAGE` and `PB_IMAGE_TAG`. It must keep working unchanged, so the
`build:` lines stay in the repository's file. Compose pulls an image first and builds it only when the
registry has no such tag, so one file serves both.

## Tasks

1. **Compose defaults.** `docker-compose.yml` images default to
   `ghcr.io/obramko/plastic-barrel[-nginx]:${PB_IMAGE_TAG:-latest}`; `.env.example` leaves `PB_IMAGE` and
   `PB_IMAGE_TAG` empty and says how to build from the code instead. `pnpm docker:check` builds under a
   local name and checks the defaults with `docker compose config --images`.
2. **Release compose file.** `tools/release/compose-asset.ts` (test first): the repository's file with the
   default tag pinned to the release and the `build:` lines removed, so a pull that fails reports the
   real problem instead of a missing build folder.
3. **Images workflow.** `.github/workflows/images.yml`, on a `v*` tag push and as a reusable workflow:
   both images for `linux/amd64` and `linux/arm64` on native runners, pushed by digest, joined into one
   multi-platform image tagged `x.y.z`, `x.y` and `latest` (a pre-release only `x.y.z-rc.n`).
4. **Release workflow.** `.github/workflows/release.yml`: release-please (`release-please-config.json`,
   `.release-please-manifest.json`, `CHANGELOG.md`), then `images.yml`, then the compose file and
   `env.example` attached to the release. It runs only while the repository is public.
5. **Docs.** `CONTRIBUTING.md` "Releases"; `docs/user` install, Docker Compose (images and versions,
   building yourself, restore, upgrade, Portainer) and Raspberry Pi pages in English and Ukrainian.

## Checks

- `pnpm exec vitest run tools/release`, `pnpm --filter @plastic-barrel/tools typecheck`.
- `docker compose config --images` with the check's env, with empty values and with a registry name;
  the release file in an empty folder with `env.example`.
- The workflows by reading (no `actionlint` on this machine). Nothing runs against GHCR or GitHub
  before the owner merges.
