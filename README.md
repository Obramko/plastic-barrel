# plastic-barrel

A self-hosted, open-source manager for 3D-printer farms. It starts with Klipper printers behind Moonraker.

It is built for small farms where operators do other work and visit the printers in rounds. The manager
plans prints around those visits and around power limits, so operators can clear several printers in one
visit and printers do not sit idle overnight. Tapping "plate cleared" on the web, in a bot or on the
printer itself starts the next plate.

## Status

Early development. Nothing here is usable yet.

## Documents

- Design: [docs/superpowers/specs/2026-10-25-farm-manager-design.md](docs/superpowers/specs/2026-10-25-farm-manager-design.md)
- Running a farm with Docker Compose: [docs/deployment/docker-compose.md](docs/deployment/docker-compose.md)
- Deploying file storage: [docs/deployment/file-storage.md](docs/deployment/file-storage.md)
- Contributing: [CONTRIBUTING.md](CONTRIBUTING.md)
- Instructions for coding agents: [AGENTS.md](AGENTS.md)

## Licence

[AGPL-3.0](LICENSE)
