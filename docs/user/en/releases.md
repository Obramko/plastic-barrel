---
title: Releases
description: What each version of Plastic Barrel brings, and what to do before you upgrade to it.
---

# Releases

What each version brings, newest first. [Upgrading](running-the-server/docker-compose.md#upgrading) has the
commands to back up and upgrade. The full list of changes and the files of a version are on the
[releases page](https://github.com/Obramko/plastic-barrel/releases) on GitHub.

## 0.2.0 (2026-12-31)

The farm can now fill a print bed with copies of a part for you, and an order can have several dates. The bot warns you before a spool runs out during a print and can take commands in plain words on Telegram.

### 🗓️ Queue and starts

#### ✨ New

- **Missing part first.** A free printer now prefers the part an order still lacks for its nearest date. This is on after the upgrade in every queue except Night ones, and you can switch back to Less idle time for the farm, a location or a queue. ([#182](https://github.com/Obramko/plastic-barrel/pull/182))
- **Repeating files.** A file that repeats its plate is now counted pass by pass, and the farm can end it once the queue has enough or another plate should go next. Upload older files again to get this; it has only been tried on a simulator, and you should turn on The code clears the plate itself only if your code reliably does that. ([#174](https://github.com/Obramko/plastic-barrel/pull/174))
- A plate with an unknown filament now waits on its own while printers carry on with other plates. The farm page lists such plates under Needs you, so you can link the filament. ([#202](https://github.com/Obramko/plastic-barrel/pull/202))

#### 🔧 Fixed

- A cleared printer no longer waits for others when it has no real choice of plate, or for a printer in manual or repair. It only waits where that can change which plate gets picked. ([#167](https://github.com/Obramko/plastic-barrel/pull/167))

### 🖨️ Printers and cameras

#### ✨ New

- **Move with camera.** The Control tab can now show the camera beside the movement buttons, so you can move a printer you are not standing next to. Moves also go one at a time now, and the next one waits until the head has arrived. ([#166](https://github.com/Obramko/plastic-barrel/pull/166))
- **Filament sensor mark.** A small spool beside a printer's name now shows what its filament sensor sees, also on the kiosk. It stands out when a print or automatic start needs filament. ([#163](https://github.com/Obramko/plastic-barrel/pull/163))

#### 🔧 Fixed

- A printer prepared at its own screen no longer gets stuck hot while it waits to start. If heat that a person set holds a start back, the farm now says so. ([#168](https://github.com/Obramko/plastic-barrel/pull/168))

### 🧵 Filament and spools

#### ✨ New

- **Guided filament change.** Change filament on the printer page or kiosk leads you through unloading, loading and recording the new spool. The printer needs load and unload macros, and no print starts on it while the change is open. ([#160](https://github.com/Obramko/plastic-barrel/pull/160))
- **Corrected spool grams.** Grams left on a spool are now corrected for how much each printer really uses, once the farm has learned that, and a scales icon marks such numbers. A new setting, off by default, writes the corrected weight to Spoolman. ([#180](https://github.com/Obramko/plastic-barrel/pull/180))
- The farm now names the filament profile that holds a plate up and shows where to link it. A dot in the menu also shows that a page inside a closed group needs attention. ([#201](https://github.com/Obramko/plastic-barrel/pull/201))

#### 🔧 Fixed

- On printers with several heads, spool changes are recorded on the right head, including changes during heating. A spool picked in the start dialog is now put on its head before the print. ([#209](https://github.com/Obramko/plastic-barrel/pull/209), [#211](https://github.com/Obramko/plastic-barrel/pull/211))
- A spool set in Fluidd or Mainsail now stays on its head, and idle heads show colours, name, maker and comment. If a head already shows the wrong spool after the upgrade, pick the right one in the farm once. ([#190](https://github.com/Obramko/plastic-barrel/pull/190), [#213](https://github.com/Obramko/plastic-barrel/pull/213))

### 📐 Plates, files and slicers

#### ✨ New

- **Fill the bed.** From a plate or a part page, pick the counts, parts and printer profiles, and get projects to open in OrcaSlicer with the copies already laid out, even for parts that lie at an angle. You can rename parts, and for a profile without its own project you choose the printer, filament and process in OrcaSlicer. ([#192](https://github.com/Obramko/plastic-barrel/pull/192), [#198](https://github.com/Obramko/plastic-barrel/pull/198), [#199](https://github.com/Obramko/plastic-barrel/pull/199), [#203](https://github.com/Obramko/plastic-barrel/pull/203), [#205](https://github.com/Obramko/plastic-barrel/pull/205), [#206](https://github.com/Obramko/plastic-barrel/pull/206), [#207](https://github.com/Obramko/plastic-barrel/pull/207), [#208](https://github.com/Obramko/plastic-barrel/pull/208))
- **Filling on the server.** Bed filling can now run on the server, so you can close the page and find the beds later on any device. You choose this under Compute, or set it for everyone in the farm settings. ([#194](https://github.com/Obramko/plastic-barrel/pull/194), [#203](https://github.com/Obramko/plastic-barrel/pull/203))
- **Plates for filled beds.** The farm can create a plate for each filled bed, and it recognises the sliced file when you send it from OrcaSlicer with the farm's plugin. Until then the plate's page keeps the project for download and lets you add the sliced file by hand. ([#193](https://github.com/Obramko/plastic-barrel/pull/193), [#203](https://github.com/Obramko/plastic-barrel/pull/203))
- **Merge parts.** If the same piece is in your catalog twice, you can now merge the two and keep one. You see what will change first, and there is no undo. ([#200](https://github.com/Obramko/plastic-barrel/pull/200))

#### 🔧 Fixed

- With plugin 1.4.3, OrcaSlicer finds the farm address and key saved in your printer profile again, so sending works. ([#204](https://github.com/Obramko/plastic-barrel/pull/204))

### 📦 Orders and parts

#### ✨ New

- **Several order dates.** One order can now have several dates, each with its own quantity, for example 100 by Monday and the rest later. The farm shows what each date still lacks and whether it will be late. ([#181](https://github.com/Obramko/plastic-barrel/pull/181))

#### 🔧 Fixed

- Order forecasts now count running prints and queue caps that are too low, so some orders may newly show as late, and the late mark says why when it has no day. Forecasts also update right after you pause or resume something, and the Queues page no longer says the scheduler is off while it is on. ([#183](https://github.com/Obramko/plastic-barrel/pull/183))

### 💬 Chats and notifications

#### ✨ New

- **Runout warnings.** The message about the next visit now names spools likely to run out before their print ends and what to bring. A setting can also send an alert with a sound to people on site to change a spool right away. ([#212](https://github.com/Obramko/plastic-barrel/pull/212))
- **Commands in plain words.** Tell the Telegram bot to queue a part, pause or cancel a print, or correct an order count, and it shows what it understood before you press a button. Claude Haiku 5.5 is checked for Simple mode and Claude Sonnet 5.6 for Smart mode, and a new permission controls who may give commands. ([#184](https://github.com/Obramko/plastic-barrel/pull/184), [#185](https://github.com/Obramko/plastic-barrel/pull/185))
- **Spools from the bot.** You can tell the bot which spool you put on a printer, or have it load or unload filament, which heats the nozzle after you press the button. With commands on, the names of your filaments now go to the AI too. ([#189](https://github.com/Obramko/plastic-barrel/pull/189))

#### 🔧 Fixed

- One empty spool no longer rings you several times, and people who answered a visit don't get the repeat for that printer. Spool replacements recorded late are now counted in the visit message. ([#210](https://github.com/Obramko/plastic-barrel/pull/210))

### 🤖 Help from an AI

#### ✨ New

- **Camera pictures.** Ask in Help or Telegram to see a printer and you get a fresh camera picture. The picture is not sent to the AI, but in a group chat everyone there sees it. ([#165](https://github.com/Obramko/plastic-barrel/pull/165))
- AI answers now come with steps, links and pictures. Questions about work at a printer, such as changing filament, are answered from the farm's documentation first. ([#156](https://github.com/Obramko/plastic-barrel/pull/156), [#157](https://github.com/Obramko/plastic-barrel/pull/157))
- **Your own AI client.** You can connect Claude or another AI client to read your farm and ask about it, without letting it change anything. It is off until you turn on AI clients in the farm settings. ([#173](https://github.com/Obramko/plastic-barrel/pull/173))

#### 🔧 Fixed

- The bot answers questions sooner. ([#188](https://github.com/Obramko/plastic-barrel/pull/188))

### 👥 People and access

#### ✨ New

- **Teams.** You can group people into a team and use it in queue conditions about who is on shift. Change the team once and every queue that names it follows. ([#171](https://github.com/Obramko/plastic-barrel/pull/171))

### 📱 App, phone and kiosk

#### ✨ New

- **Quick search.** Press Ctrl+K, or Cmd+K on a Mac, or tap Search to find a printer, order, part, plate, customer or page by name. ([#172](https://github.com/Obramko/plastic-barrel/pull/172))

#### 🔧 Fixed

- Tabs on a computer are no longer cut off, long menus scroll on a phone, and lists on a kiosk are bigger and easier to tap. ([#161](https://github.com/Obramko/plastic-barrel/pull/161), [#177](https://github.com/Obramko/plastic-barrel/pull/177), [#186](https://github.com/Obramko/plastic-barrel/pull/186))

### 🛠️ Server and setup

#### ✨ New

- **Replace from backup.** An archive can now replace a farm that already holds data, using a command that first saves a copy of the current farm. After any restore every printer needs a check, and after a replacement auto starts are off. ([#175](https://github.com/Obramko/plastic-barrel/pull/175))
- **Restore without key.** You can now restore an archive even if its `PB_SECRET_KEY` is lost. The farm then lists the passwords and keys you have to enter again. ([#176](https://github.com/Obramko/plastic-barrel/pull/176))

#### 🔧 Fixed

- Forecasts are computed faster, the moving logo puts less load on your device, and the server no longer stalls while stopping because of an already answered request. ([#170](https://github.com/Obramko/plastic-barrel/pull/170), [#196](https://github.com/Obramko/plastic-barrel/pull/196))

## 0.1.0 (2026-12-22)

First public release.
