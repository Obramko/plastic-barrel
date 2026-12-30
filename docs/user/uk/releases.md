---
title: Релізи
description: Що нового в кожній версії Plastic Barrel і що зробити перед оновленням на неї.
---

# Релізи

Що нового в кожній версії, найновіша вгорі. Команди для резервної копії й оновлення є в розділі
[Оновлення](running-the-server/docker-compose.md#оновлення). Повний список змін і файли кожної версії лежать
на [сторінці релізів](https://github.com/Obramko/plastic-barrel/releases) на GitHub.

## 0.2.0 (2026-12-30)

<!-- no text was written -->

Список змін англійською.

- show an idle head's colours, name, maker and comment ([#213](https://github.com/Obramko/plastic-barrel/pull/213))
- warn before the spool of a running print runs out ([#212](https://github.com/Obramko/plastic-barrel/pull/212))
- keep the spools of a print on several heads right when the printer switches them ([#211](https://github.com/Obramko/plastic-barrel/pull/211))
- ring once about a spool and count every replacement ([#210](https://github.com/Obramko/plastic-barrel/pull/210))
- count a spool changed before a print on several tools begins ([#209](https://github.com/Obramko/plastic-barrel/pull/209))
- turn parts with platenest 0.5.0 instead of our own code ([#208](https://github.com/Obramko/plastic-barrel/pull/208))
- search anew for beds that were found by the rules before #206 ([#207](https://github.com/Obramko/plastic-barrel/pull/207))
- find more copies of a part that lies at an angle ([#206](https://github.com/Obramko/plastic-barrel/pull/206))
- beds without a project, and a choice of parts ([#205](https://github.com/Obramko/plastic-barrel/pull/205))
- find the farm address of a printer profile again ([#204](https://github.com/Obramko/plastic-barrel/pull/204))
- six faults of filling a bed ([#203](https://github.com/Obramko/plastic-barrel/pull/203))
- let only the plate with an unknown filament wait ([#202](https://github.com/Obramko/plastic-barrel/pull/202))
- say which filament profile holds a plate up and where to link it ([#201](https://github.com/Obramko/plastic-barrel/pull/201))
- merge parts of the catalog that are the same thing ([#200](https://github.com/Obramko/plastic-barrel/pull/200))
- show every printer profile when filling a bed ([#199](https://github.com/Obramko/plastic-barrel/pull/199))
- fill the bed from the page of a part ([#198](https://github.com/Obramko/plastic-barrel/pull/198))
- forecast sooner and animate the logo cheaply ([#196](https://github.com/Obramko/plastic-barrel/pull/196))
- fill beds on the server while the page is closed ([#194](https://github.com/Obramko/plastic-barrel/pull/194))
- give every filled bed a plate that knows its file ([#193](https://github.com/Obramko/plastic-barrel/pull/193))
- fill the bed with copies of a plate's part ([#192](https://github.com/Obramko/plastic-barrel/pull/192))
- keep a spool set in Fluidd on the head it was set for ([#190](https://github.com/Obramko/plastic-barrel/pull/190))
- change a spool, load and unload filament from the bot ([#189](https://github.com/Obramko/plastic-barrel/pull/189))
- show every tab of a page on a computer ([#186](https://github.com/Obramko/plastic-barrel/pull/186))
- answer questions in the bot sooner ([#188](https://github.com/Obramko/plastic-barrel/pull/188))
- name the models checked for commands in the bot ([#185](https://github.com/Obramko/plastic-barrel/pull/185))
- tell the farm what to do in plain words, stage 1 ([#184](https://github.com/Obramko/plastic-barrel/pull/184))
- forecast every order from what is known of its parts ([#183](https://github.com/Obramko/plastic-barrel/pull/183))
- print the part an order lacks for its nearest date first ([#182](https://github.com/Obramko/plastic-barrel/pull/182))
- an order with several dates ([#181](https://github.com/Obramko/plastic-barrel/pull/181))
- count a file that repeats its plate pass by pass ([#174](https://github.com/Obramko/plastic-barrel/pull/174))
- spool grams corrected for the printer ([#180](https://github.com/Obramko/plastic-barrel/pull/180))
- a menu that does not fit the screen scrolls ([#177](https://github.com/Obramko/plastic-barrel/pull/177))
- restore an archive whose encryption key is lost ([#176](https://github.com/Obramko/plastic-barrel/pull/176))
- replace a farm that holds data with an archive ([#175](https://github.com/Obramko/plastic-barrel/pull/175))
- let people's AI clients read the farm over MCP ([#173](https://github.com/Obramko/plastic-barrel/pull/173))
- find anything on the farm by name ([#172](https://github.com/Obramko/plastic-barrel/pull/172))
- teams in the queue condition on who is on shift ([#171](https://github.com/Obramko/plastic-barrel/pull/171))
- a stop no longer waits for a connection it has answered ([#170](https://github.com/Obramko/plastic-barrel/pull/170))
- start a print after a long wait on a prepared printer ([#168](https://github.com/Obramko/plastic-barrel/pull/168))
- a printer without a choice of plates starts once cleared ([#167](https://github.com/Obramko/plastic-barrel/pull/167))
- move a printer with its camera in view ([#166](https://github.com/Obramko/plastic-barrel/pull/166))
- a spool beside a printer's name shows its filament sensor ([#163](https://github.com/Obramko/plastic-barrel/pull/163))
- show what a printer's camera sees in the AI's answers ([#165](https://github.com/Obramko/plastic-barrel/pull/165))
- lead a person through a filament change ([#160](https://github.com/Obramko/plastic-barrel/pull/160))
- give the AI's answers paragraphs, steps, links and pictures ([#157](https://github.com/Obramko/plastic-barrel/pull/157))
- answer work at a printer from the documentation first ([#156](https://github.com/Obramko/plastic-barrel/pull/156))
- lists on a kiosk are large enough to tap and stand out ([#161](https://github.com/Obramko/plastic-barrel/pull/161))

## 0.1.0 (2026-12-22)

Перший публічний реліз.
