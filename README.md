# Plastic Barrel

A self-hosted manager for a farm of 3D printers that run Klipper with Moonraker. You run it on a machine
of your own, and the people on the farm open it in a browser, on a computer or a phone.

![The Farm page: the next visit at the top, a printer that needs a check, and four printers with their progress](docs/user/screenshots/en/farm-overview.png)

## Who it is for

Small farms where the people who clear the printers also do other work. They come to the printers from
time to time instead of standing next to them. The manager plans around those visits: it tells people
when to come, so one trip clears several printers and no printer stands idle for hours with a finished
plate on it.

It has been load-tested with 60 simulated printers on the resources of a 4-core server with 8 GB of
memory. A Raspberry Pi is enough for a smaller farm.

## What it does

- Shows every printer on one page: what it prints, how far along it is, when it finishes, and which
  printers need a person now.
- Puts printers that finish close together into one visit and says when to go.
- Takes the next plate from your queues once a person marks the bed cleared, on the web, on a kiosk
  screen by the printers or from the chat bot. New printers start in manual mode, and the scheduler is
  off on a new install, so nothing prints by itself until you turn it on.
- Counts the parts each plate made toward its queue row and its order.
- Holds back a printer it could not watch, such as after a power cut, until someone has checked it.
- Talks to people through a Telegram bot or a Google Chat bot: reminders, failures, buttons to clear a
  plate.
- Works with Spoolman for spools and filament, and with OrcaSlicer through a plugin that sends sliced
  files to the farm.
- Speaks English and Ukrainian.

## Install it in ten minutes

You need a Linux machine that stays on, with [Docker Engine](https://docs.docker.com/engine/install/) and
its Compose plugin, and printers it can reach over the network by IP address. The images are published
for `linux/amd64` and `linux/arm64`. Run the commands as a user in the `docker` group, or with `sudo`.

1. Make a folder and download the Compose file and the example settings of the latest release:

   ```sh
   mkdir plastic-barrel && cd plastic-barrel
   curl -fLO https://github.com/Obramko/plastic-barrel/releases/latest/download/docker-compose.yml
   curl -fL -o .env.example https://github.com/Obramko/plastic-barrel/releases/latest/download/env.example
   ```

2. Make the settings file with two fresh secrets:

   ```sh
   cp .env.example .env
   sed -i "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$(openssl rand -hex 24)|" .env
   sed -i "s|^PB_SECRET_KEY=.*|PB_SECRET_KEY=$(openssl rand -base64 32)|" .env
   chmod 600 .env
   ```

   Keep a copy of `PB_SECRET_KEY` away from this machine. Printer API keys are encrypted with it, so a
   database backup is useless without it.

3. Open `.env` and set the first admin's name and a password of at least 8 characters in
   `PB_BOOTSTRAP_ADMIN` and `PB_BOOTSTRAP_PASSWORD`.

4. Start it:

   ```sh
   docker compose up -d --wait
   ```

5. Open `http://<machine>:8080` and sign in. Then empty the two admin lines in `.env` and run the same
   command again.

[Install the manager](docs/user/en/getting-started/install.md) has the details, and
[Running a farm with Docker Compose](docs/user/en/running-the-server/docker-compose.md) covers HTTPS,
backups and upgrades. Do not open port 8080 to the internet.

## Documentation

- The user documentation, in English and Ukrainian, is in [docs/user](docs/user/README.md). The same pages
  are a website on GitHub Pages, and every install serves them at `/docs`; the **Help** item in the
  app's menu opens them.
- [Report a security problem](SECURITY.md) privately.
- [Contributing](CONTRIBUTING.md), and [AGENTS.md](AGENTS.md) for coding agents.
- How it is built: [the architecture](docs/architecture.md) and
  [the design](docs/superpowers/specs/2026-10-25-farm-manager-design.md).

## Status

A young project. Expect rough edges, back up before you upgrade, and read the release notes first.

## Licence

[AGPL-3.0](LICENSE)
