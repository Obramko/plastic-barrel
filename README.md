<div align="center">

<img src="packages/web/public/icon-512.png" alt="" width="112">

# Plastic Barrel

**Runs your 3D-printer farm, so you only walk to it when it is worth the trip.** 🖨️🐈

🇬🇧 **English** · 🇺🇦 [Українська](README.uk.md)

[![Klipper + Moonraker](https://img.shields.io/badge/Klipper-Moonraker-D9B064?style=for-the-badge&labelColor=181A1F)](https://www.klipper3d.org/)
[![Docker: amd64, arm64](https://img.shields.io/badge/Docker-amd64%20%7C%20arm64-4C9BE8?style=for-the-badge&logo=docker&logoColor=white&labelColor=181A1F)](#-install-it-in-ten-minutes)
[![AGPL-3.0](https://img.shields.io/badge/licence-AGPL--3.0-5FBF8F?style=for-the-badge&labelColor=181A1F)](LICENSE)

[📖 Documentation](https://obramko.github.io/plastic-barrel/) · [🚀 Install](#-install-it-in-ten-minutes) · [🧩 OrcaSlicer plugin](https://obramko.github.io/plastic-barrel/getting-started/orcaslicer-plugin) · [🤝 Contributing](CONTRIBUTING.md)

<img src="docs/user/screenshots/en/farm-overview.png" alt="The Farm page: the next visit at the top, a printer that needs a check, and four printers with their progress" width="900">

</div>

Plastic Barrel is a self-hosted manager for a farm of 3D printers that run Klipper with Moonraker. It runs on
a machine of your own, and the people on the farm open it in a browser, on a computer or a phone.

## 🐾 Who it is for

Small farms where the people who clear the printers also do other work. They come to the printers from time to
time, and the manager plans around those visits: it tells people when to come, so one trip clears several
printers and none of them waits for hours with a finished plate.

It has been load-tested with 60 simulated printers on the resources of a 4-core server with 8 GB of memory. A
Raspberry Pi is enough for a smaller farm. 🍓

## ✨ What it does

| | |
|---|---|
| 👀 **The whole farm on one page** | What each printer prints, when it finishes, and which ones need a person now |
| 🚶 **Visits** | Printers that finish close together become one visit, with the time to go |
| 📋 **Queues** | Once the bed is marked cleared, the next plate starts from your queues |
| 📦 **Orders** | Every plate counts its parts toward the order they are for |
| 🛟 **Checks** | A printer the farm lost sight of, such as after a power cut, waits until someone has looked at it |
| 💬 **Chat bots** | Telegram or Google Chat: reminders, failures, and buttons to clear a plate |
| 📟 **Kiosk** | A touch screen next to the printers |
| 🧵 **Spools** | Works with Spoolman for spools and filament |
| 🧩 **Slicer** | An OrcaSlicer plugin sends sliced files straight to the farm |
| 🌍 **Two languages** | English and Ukrainian |

> [!NOTE]
> Nothing prints by itself until you say so: a new printer starts in manual mode, and the scheduler is off on
> a new install.

## 📸 A look inside

<table>
<tr>
<td width="50%"><img src="docs/user/screenshots/en/print-schedule.png" alt="The print schedule: what each printer prints today and tonight"><br>🗓️ The print schedule for the day and the night</td>
<td width="50%"><img src="docs/user/screenshots/en/queues-list.png" alt="The queues: a manual one, one for the day and one for the night"><br>📋 Queues for the day, the night and everything else</td>
</tr>
<tr>
<td><img src="docs/user/screenshots/en/kiosk-overview.png" alt="The kiosk: the next visit and the printers that need a person"><br>📟 The kiosk by the printers</td>
<td align="center"><img src="docs/user/screenshots/en/farm-phone.png" alt="The Farm page on a phone" width="220"><br>📱 The farm on a phone</td>
</tr>
</table>

## 🚀 Install it in ten minutes

> [!IMPORTANT]
> The first release, `v0.1.0`, is not out yet, so the downloads below do not work until it is. Until then,
> [build the manager from the source](https://obramko.github.io/plastic-barrel/getting-started/install#building-it-from-the-code-instead).

You need a Linux machine that stays on, with [Docker Engine](https://docs.docker.com/engine/install/) and its
Compose plugin, and printers it can reach over the network by IP address. The images are for `linux/amd64` and
`linux/arm64`. Run the commands as a user in the `docker` group, or with `sudo`.

1. 📥 Make a folder and download the Compose file and the example settings of the latest release:

   ```sh
   mkdir plastic-barrel && cd plastic-barrel
   curl -fLO https://github.com/Obramko/plastic-barrel/releases/latest/download/docker-compose.yml
   curl -fL -o .env.example https://github.com/Obramko/plastic-barrel/releases/latest/download/env.example
   ```

2. 🔑 Make the settings file with two fresh secrets:

   ```sh
   cp .env.example .env
   sed -i "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$(openssl rand -hex 24)|" .env
   sed -i "s|^PB_SECRET_KEY=.*|PB_SECRET_KEY=$(openssl rand -base64 32)|" .env
   chmod 600 .env
   ```

   Keep a copy of `PB_SECRET_KEY` away from this machine. Printer API keys are encrypted with it, so a
   database backup is useless without it.

3. 👤 Open `.env` and set the first admin's name and a password of at least 8 characters in
   `PB_BOOTSTRAP_ADMIN` and `PB_BOOTSTRAP_PASSWORD`.

4. ▶️ Start it:

   ```sh
   docker compose up -d --wait
   ```

5. 🎉 Open `http://<machine>:8080` and sign in. Then empty the two admin lines in `.env` and run the same
   command again.

[Install the manager](https://obramko.github.io/plastic-barrel/getting-started/install) has the details, and
[Running a farm with Docker Compose](https://obramko.github.io/plastic-barrel/running-the-server/docker-compose) covers HTTPS, backups and
upgrades.

> [!WARNING]
> Do not open port 8080 to the internet.

## 📚 Read more

- 📖 [The documentation](https://obramko.github.io/plastic-barrel/), in English and [Ukrainian](https://obramko.github.io/plastic-barrel/uk/). Every install also has it at `/docs`:
  the **Help** item in the app's menu opens it.
- 🏗️ How it is built: [the architecture](docs/architecture.md) and
  [the design](docs/superpowers/specs/2026-10-25-farm-manager-design.md).
- 🤝 [Contributing](CONTRIBUTING.md), and 🤖 [AGENTS.md](AGENTS.md) for coding agents.
- 🔒 [Report a security problem](SECURITY.md) privately.

## 🌱 Status

A young project. Expect rough edges, back up before you upgrade, and read the release notes first.

## ⚖️ Licence

[AGPL-3.0](LICENSE)
