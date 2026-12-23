---
title: Install the manager
description: Start the manager with Docker Compose on one machine and sign in as the first admin.
---

# Install the manager

At the end of this page the manager runs on one machine of yours, and you are signed in to it as its
first admin.

## What you need

- A machine that stays on, running Linux with Docker Engine and its Compose plugin. A small server or a
  Raspberry Pi with a 64-bit system is enough; [Running a farm on a Raspberry Pi](../running-the-server/raspberry-pi.md)
  has advice for one. Docker's [install guide](https://docs.docker.com/engine/install/) has the steps for
  each system. Once it is installed, `docker compose version` prints version 2 or later.
- A user who may run Docker: a member of the `docker` group, or put `sudo` in front of each `docker`
  command on this page.
- Printers running Klipper and Moonraker that this machine can reach over the network, by IP address or by
  a name your DNS server knows. Names that only work through mDNS, such as `scratching-post.local`, do not
  work from inside Docker.
- Internet access on the first start, which downloads the manager's images. They are published for
  `linux/amd64` and `linux/arm64`, so a Raspberry Pi runs the same ones.

## 1. Get the files

Make a folder for the farm and download two files of the newest release into it: the Compose file and
an example of the settings file. The commands below run in that folder.

```sh
mkdir plastic-barrel && cd plastic-barrel
curl -fLO https://github.com/Obramko/plastic-barrel/releases/latest/download/docker-compose.yml
curl -fL -o .env.example https://github.com/Obramko/plastic-barrel/releases/latest/download/env.example
```

The Compose file of a release runs the images of that release. For an older one, put its tag in place
of `latest/download`, for example `download/v0.1.0`. The [releases page](https://github.com/Obramko/plastic-barrel/releases)
lists them with what changed in each.

## 2. Make the settings file

The manager reads its settings from a file called `.env`. Copy the example and fill in its two secrets:

```sh
cp .env.example .env
sed -i "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$(openssl rand -hex 24)|" .env
sed -i "s|^PB_SECRET_KEY=.*|PB_SECRET_KEY=$(openssl rand -base64 32)|" .env
chmod 600 .env
```

The last command lets only you read the file, because it holds the farm's secrets. Keep a copy of
`PB_SECRET_KEY` somewhere safe, away from the machine. The manager encrypts printer API keys and other
secrets with it. A backup restored without it comes back
[without those secrets](../running-the-server/docker-compose.md#when-the-key-is-lost).

## 3. Name the first admin

Open `.env` in a text editor and set the first admin's name and password. The password needs at least 8
characters.

```sh
PB_BOOTSTRAP_ADMIN=whiskers
PB_BOOTSTRAP_PASSWORD=choose-a-long-one
```

## 4. Start it

```sh
docker compose up -d --wait
```

The command downloads the images, starts them and returns once everything is up. Open `http://<machine>:8080` in a browser, with the machine's
name or IP address in place of `<machine>`, and sign in with the name and password from step 3.

## 5. Remove the first admin's password from the file

The manager reads `PB_BOOTSTRAP_ADMIN` and `PB_BOOTSTRAP_PASSWORD` only while it has no users, so they are
no longer needed. Empty both lines in `.env` and apply the change:

```sh
docker compose up -d --wait
```

Every later change to `.env` is applied the same way.

## Building it from the code instead

To run your own build, clone the repository and work in its folder. In `.env`, set
`PB_IMAGE=plastic-barrel` and `PB_IMAGE_TAG=local`, then start with `docker compose up -d --build --wait`
in step 4. Compose then builds both images on your machine, which takes several minutes the first time.

## If people reach it from outside your network

The manager serves plain HTTP on port 8080. Do not open that port to the internet. To reach the farm
from outside, put HTTPS in front of it, for example with a Cloudflare tunnel, which needs no open port:
[HTTPS](../running-the-server/docker-compose.md#https) has the steps.

## More about the server

[Running a farm with Docker Compose](../running-the-server/docker-compose.md) covers backups, upgrades,
logs, the Telegram bot's service and everything else about the server itself.

## Next

[Set up the farm](first-sign-in.md).
