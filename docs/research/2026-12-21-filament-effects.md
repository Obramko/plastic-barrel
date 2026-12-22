# Filament effects in public filament databases: research notes

Research date: 2026-12-21. Question: which effects do filaments have besides their colour, what do
makers call them, and does any source give them in a form the farm can read? The result feeds
`docs/superpowers/specs/2026-12-21-filament-effects-design.md`.

| Source | What was read |
|---|---|
| [SpoolmanDB](https://github.com/Donkie/SpoolmanDB) | every filament file: 10,502 records, 7,067 different filaments of 92 makers |
| [OpenPrintTag specification](https://github.com/OpenPrintTag/openprinttag-specification/blob/main/data/tags_enum.yaml) | the list of material tags |
| [OpenPrintTag database](https://github.com/OpenPrintTag/openprinttag-database) | 16,775 materials and their tags |

## What the sources can say about an effect

**Spoolman** has no field for it. A filament has a name, a material, one hex or several with their
direction, and free extra fields. The effect is in the name or nowhere.

**SpoolmanDB** has four fields: `finish` (matte or glossy), `pattern` (marble or sparkle),
`translucent` and `glow`. There is nothing for silk, metallic, wood, chameleon or thermochromic. We did
not check whether Spoolman keeps these fields anywhere when a person adds a filament from SpoolmanDB.

**OpenPrintTag** has a tag for most of them: matte, silk, translucent, transparent, iridescent,
pearlescent, glitter, glow in the dark, neon, colour change by light, colour change by temperature, and
"imitates wood, metal, marble or stone".

## How often each effect appears

SpoolmanDB counts names that hold the effect's word and no other effect's. OpenPrintTag counts
materials with the tag.

| Effect | Words in names | SpoolmanDB names | OpenPrintTag materials |
|---|---|---|---|
| matte | matte, matt | 669 | 1,371 |
| silk | silk, satin | 578 | 1,749 |
| transparent | transparent, translucent, clear | 441 | 957 translucent, 253 transparent |
| glitter | sparkle, glitter, galaxy | 168 | 630 |
| glow | glow | 139 | 196 |
| neon | neon, fluorescent | 110 | 317 |
| metallic | metallic, metal | 100 | not counted |
| wood | wood | 73 | 153 |
| marble | marble, granite | 58 | 142 |
| chameleon | chameleon, shifting | about 35 | 262 iridescent |
| pearl | pearl | 28 | not counted |
| thermochromic | thermochromic | 12 | not counted |

About a third of all SpoolmanDB names hold an effect word. Carbon appears in 204 names, but there the
material already says it (PETG-CF).

## Findings

1. **One effect per filament is enough.** 63 of 7,067 names hold the words of two effects. The most
   common pair is silk with sparkle, 16 names.
2. **A maker's word needs a list of synonyms.** Glitter is sold as sparkle, glitter, galaxy and magic.
   Of 85 names with "galaxy" or "galactic", SpoolmanDB marks 46 as sparkle. The other 39 may be plain or
   may have the field unfilled; the data does not say which.
3. **The same word can mean different things.** "Magic" alone is glitter, "Silk Magic" is a silk
   filament of two colours, and "Marble Magic" is marble. A farm has to be able to correct a match.
4. **The hex value misleads.** A glow filament's hex is its look in daylight: a blue one is listed as
   pale lavender. Nothing in the hex tells matte from silk.
5. **Pastel and glossy are not effects.** Pastel is a pale shade, so it belongs to the colour. Glossy is
   what an ordinary filament looks like. Series names such as "Hyper" or "Basic" describe print speed
   or price.
