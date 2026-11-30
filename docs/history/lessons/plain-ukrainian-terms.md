# Plain Ukrainian, not literal translation

## What we tried

Ukrainian strings were translated word for word from English: the clearing hold became «пауза
очищення», a plate «пластина», a folder «папка».

## What went wrong

The words read as machine translation, and one of them named the wrong mechanism: a pause is something
else on a printer.

## What we do now

Use the farm's words from the message catalog: «заборона зняття» for the clearing hold and «блокування»
for a print block (two different things), «плита» for a plate, «тека» for a folder, «обхід» for a planned
visit; "cold pull" stays in English. Describe a feature in plain words first and give every setting a
description with an example. The interface addresses people formally («ви»).
