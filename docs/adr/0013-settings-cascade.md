# 0013. Settings resolve along named scales of levels, from the most specific one found

Status: Accepted · Date: 2026-10-27 · Spec: 2.1.8, 3.1a, 4.3.4, 9.4a; scheduler draft 14

## Context

ADR 0011 gave settings two layers: the farm default and a person's override. The scheduler draft asks for
more. The idle-time threshold N, the minimum saving that replaces a reservation, the cooling time, the
deadline warning lead time and the clearing duration each need a value that can differ by printer group,
printer model or order, with the farm value as the fallback. The same pattern will keep coming back.
Without one mechanism each setting grows its own table or column and its own lookup code.

The owner also wants the screen to explain where a value can come from. A person who changes a setting and
sees nothing change usually has a more specific value set elsewhere.

## Decision

- **Levels and scales.** A level is a kind of thing a value can be attached to: `farm`, `location`,
  `place`, `printer`, `model`, `profile` (a printer profile, spec 3.2), `order` and `user`. Levels are
  not one line. A scale is an ordered chain of levels from the least specific to the most specific, and
  there are several. A small set is predefined, and a new setting picks one instead of inventing its own
  order:

  | Scale | Chain | For |
  |---|---|---|
  | `equipment` | farm, location, place, printer | where a printer stands: idle threshold N, reservation saving |
  | `catalog` | farm, model, profile, printer | what a printer is: cooling time |
  | `person` | farm, user | how a person works: language, clearing duration per printer, visit tolerance |
  | `order` | farm, order | one order: deadline warning lead time |

  A new entity adds levels, and a new scale is added the same way, in code.
- **Each setting names its scale.** The definition in code gives the scale next to the type and the
  default, and may list only some of its levels. It also carries a description, with examples where the
  choice is not obvious, which the screen shows next to the control. A setting without a description
  does not pass review. For example, the clearing duration says: how long a person takes to clear one
  printer, which the planner multiplies by the printers in a round. Definitions stay in code, so a fresh database needs no setup.
- **A context object drives the lookup.** The caller passes what it is working on: a printer, an order, a
  person, a plate. The resolver reaches each level of the setting's scale from the context (a printer
  leads to its place, location, profile and model) and walks the scale from the most specific end. The
  first level that has a value wins. A level the context cannot reach is skipped. If none has a value,
  the default from the definition applies.
- **The answer says where it came from.** The API returns the effective value, the level it came from, and
  the value at each level the context reaches, so no client merges levels itself.
- **Storage.** One table of values: setting key, level, target id and a JSON value, unique on the first
  three. The two tables of ADR 0011 move into it in a migration. A missing row means "inherit".
- **The screen shows the chain.** Next to every control the same metadata draws the scale of the
  setting, the levels where it can be set, as a row of icons. The level being edited is highlighted. If a
  more specific level already has a value, the row says so, with a link to it. Each level has a "use the inherited value"
  action that deletes its row.
- **Permissions follow the level.** `farm` needs `settings.manage`. `location` takes either
  `locations.manage` or `settings.manage`: whoever looks after the locations tunes them, and whoever may
  change the farm's values may also change them for one location. `place`, `printer`, `model`, `profile`
  and `order` need the permission for that kind of thing. `user` is the person's own.
  (Amended 2026-10-31: `locations.manage` came with the scheduler, after this record was accepted.)
- **Not settings.** Print blocks merge by the strictest value per field (scheduler draft 4b.4). That is a
  different rule and stays outside the cascade.

## Consequences

A new setting needs only a definition and, if it has a new level, a link from the context to that level.
Per-person results are computed from the person's context, as in ADR 0011. The "which level won" answer
costs one extra lookup per request, cheap at farm scale. Deleting a place, a model or an order deletes its
rows. A setting that needs two scales at once, such as a value per person and per location, is not
covered; add a combined scale when one appears.
