---
title: Running a farm on a Raspberry Pi
description: The settings worth changing when the manager runs on a Raspberry Pi.
---

# Running a farm on a Raspberry Pi

The reference farm is 50 printers on a Raspberry Pi, and nothing in the server holds a whole file in memory.
These settings are worth changing on one. Everything else is in
[Running a farm with Docker Compose](docker-compose.md).

## System

Use a 64-bit system. Every base image exists for `linux/arm64`, and Compose builds the image on the machine
that runs it. So far the image has been built and checked on `linux/amd64` only.

## Disk

Put the files volume and the database on an SSD, not an SD card. Uploads and PostgreSQL both write a lot.

A new file that would leave less free space than `fileReserveMiB` (1024 MiB by default) is refused, so on a
small disk the reserve is a large share of what you have. The reserve keeps PostgreSQL and the logs from
running into a full disk, so lower it only if you keep an eye on the free space.

## Compression level

Gcode is stored compressed. The default, level 3, suits a server with spare disk. On a Raspberry Pi, set
Compression level to 9 in Farm settings, Files, Compression. Disk space is worth more there than the extra time
each file takes to store, and reading a file is equally fast at any level.

| Level | Size against the plain file | Speed on a laptop |
|---|---|---|
| 3 | 18 to 19 % | 165 to 197 MiB/s |
| 6 | about 16 % | 74 to 81 MiB/s |
| 9 | 13.5 to 14.5 % | about 50 MiB/s |

These speeds come from a laptop; nobody has measured them on a Raspberry Pi yet. A new level applies to new files; press Repack to bring the files already stored in line.
[Compressing gcode](file-storage.md#compressing-gcode) says how that works.
