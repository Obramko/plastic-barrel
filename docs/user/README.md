---
title: Using Plastic Barrel
description: The table of contents of the user documentation, from installing the manager to running the server.
---

# Using Plastic Barrel

These pages are for the people who run a farm with Plastic Barrel: the owner who sets it up, and the
people who work with the printers every day. Read them in order the first time.

[Українською](uk/README.md)

## Getting started

From nothing to a first print.

1. [What the manager does](en/getting-started/overview.md): how a day on the farm goes, and the words the
   other pages use.
2. [Install the manager](en/getting-started/install.md): Docker Compose on one machine and the first admin.
3. [Set up the farm](en/getting-started/first-sign-in.md): the first sign-in, the language and the clock,
   locations, places and people.
4. [Add your printers](en/getting-started/printers.md): Moonraker, a profile, a place, a mode and the
   first check.
5. [Connect Spoolman](en/getting-started/spoolman.md): spools, filaments and colour names; optional.
6. [Connect an AI](en/getting-started/ai-connections.md): a model that helps name filament colours;
   optional.
7. [Let Claude read the farm](en/getting-started/ai-clients.md): ask about the farm in your own AI client;
   optional.
8. [Set up the Telegram bot](en/getting-started/telegram-bot.md): messages, reminders and buttons in
   Telegram; optional.
9. [Set up Google](en/getting-started/google.md): sign in with a Google account, new people from the
   farm's Workspace domain, and the Google Chat bot; optional.
10. [Send files from a slicer](en/getting-started/slicer-address.md): a slicer address for a printer
   profile.
11. [The plugin for OrcaSlicer](en/getting-started/orcaslicer-plugin.md): files compressed and in parts
   from OrcaSlicer 2.5, each slicer plate linked to a farm plate, the project sent along; optional.
12. [Print from the manager](en/getting-started/first-print.md): from a sliced file to a print, and to the
   parts that count for their row and order.
13. [Watch cameras in other apps](en/getting-started/cameras-in-other-apps.md): Fluidd, Mobileraker and
   other apps show a camera through the farm, with the light on; optional.

## Daily work

For the people who work with the printers.

1. [A day at the farm](en/daily-work/your-day.md): the Farm page on a phone, when to go, "I'm going" and
   the walk-through.
2. [Tell the farm when you are there](en/daily-work/presence.md): your week, breaks, quick changes and
   the calendar.
3. [Clear a plate](en/daily-work/clear-plates.md): rejects, a repeat, several printers at once.
4. [Check a printer](en/daily-work/checks.md): why a printer needs a check and what to look at.
5. [Orders and customers](en/daily-work/orders.md): make an order, its customer and deadline, and add
   a customer from the order form.
6. [Lay out the queues](en/daily-work/queues.md): queues, rows, conditions, and putting an order or a
   plate into a queue.
7. [Let the farm start prints](en/daily-work/scheduler.md): the scheduler switch, how it picks a plate,
   the decision log and the time bars.
8. [Confirm a start](en/daily-work/confirm-starts.md): the starts that wait for a person, and what
   a start shows before the bed heats.
9. [Spools and runouts](en/daily-work/spools.md): a new spool, a runout, "Spool replaced?".
10. [Clearing holds and print blocks](en/daily-work/holds-and-blocks.md): what each stops and what still
   works.
11. [Watch the printers' condition](en/daily-work/printer-condition.md): the printer that needs care
   first.
12. [See what gets rejected and why](en/daily-work/rejects.md): rejected parts by reason, printer, plate and
   filament, and the list of reasons.
13. [Control a printer](en/daily-work/printer-control.md): pause and cancel a print, heat, move, load
   filament, a cold pull and the allowed macros.
14. [Work from the chat bot](en/daily-work/chat-bot.md): commands, messages and buttons in Telegram and Google Chat.
15. [Choose what reaches your chats](en/daily-work/notification-settings.md): push on your
   devices, the shelf table, single kinds, group chats and the farm's defaults.
16. [Use the kiosk](en/daily-work/kiosk.md): the shared screen by the printers, and connecting one.
17. [Use the printer's console](en/daily-work/printer-console.md): read what the printer says and send it
   G-code.
18. [Fill the bed](en/daily-work/fill-the-bed.md): plates and projects for OrcaSlicer with several copies
   of a part on the bed, for several printers at once.

## Running the server

- [Running a farm with Docker Compose](en/running-the-server/docker-compose.md): HTTPS, backups, restoring,
  upgrades, logs.
- [Deploying file storage](en/running-the-server/file-storage.md): where files live and how to back them up.
- [Running a farm on a Raspberry Pi](en/running-the-server/raspberry-pi.md): the settings worth changing on
  one.
- [Releases](en/releases.md): what each version brings, and what to do before you upgrade to it.
