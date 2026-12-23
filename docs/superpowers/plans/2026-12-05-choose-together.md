# Printers cleared in one visit choose together

Owner's decisions of 5 December. Identical printers cleared a minute apart took different variants of
the same plate, because the player decides for each printer the moment it is cleared, and a few seconds
change which planned visit a plate lands in. Now a cleared printer waits until the rest of its visit is
cleared, or for a set time at most, and then the printers of the visit choose together.

On 23 December the owner narrowed rules 1 and 4: a printer with one possible plate does not wait, and
nobody waits for a printer in manual or in repair. Spec {7.3a} has the rules in force.

## Rules

1. A printer that was cleared waits before it chooses while another printer at its location still has
   a plate waiting for a person in the visit under way. It waits at most `chooseTogetherMin` minutes
   from its clear (a setting on the farm and on a location, 0 to 60, default 10; 0 turns waiting off).
   The first of the two ends the wait.
2. When the wait ends, every cleared printer of the visit is decided in one run, so the rules of spec
   7.3 (planned visit, common end, nearest visit, order) see the same farm for each of them.
3. A printer alone in its visit, with nothing left to clear, chooses at once.
4. A printer with nothing it could print does not wait: it says why it has nothing, as before.
5. A started print is never changed.
6. While it waits, the printer's line says "Chooses its plate together with Murka and Barsik, by
   12:07" (in Ukrainian «Вибере плиту разом з Murka і Barsik, не пізніше 12:07»).
7. While it waits, the printer heats its bed to the lowest bed temperature among the plates it could
   take, and homes when `homeWhileHeating` is on. The start then heats on to its plate's temperature.

## Tasks

1. Spec: rewrite 7.3a with the wait, marked as the owner's of 5 December.
2. Setting `chooseTogetherMin` in `packages/core/src/settings.ts` (farm, location). Tests first.
3. `packages/core/src/player/together.ts`: `waitsTogether(input)` gives each printer that waits a
   `NothingDecision` with `why: 'together'`, `until` and `withPrinterIds`. Input: `DecidePrinter.clearedAt`,
   `DecideLocation.clearing` (printers whose plate waits for a person in the visit under way),
   `DecideLocation.togetherS`. The English sentence in `explain.ts`. Tests first: the live case of
   4 December (three identical printers cleared at 0 s, 59 s and 76 s, a printer of another model
   starting a long plate in between, all three on one variant), the two K1C-like printers 28 s apart,
   a printer alone, the cap, nothing to print, the setting at 0.
4. Snapshot (`packages/api/src/player-input.ts`): `clearedAt` from the printer's last clear, `clearing`
   from the visit forecast, `togetherS` from the location's settings. Runtime (`player-runtime.ts`):
   takes the waiting printers out before `farmDecide`, logs each wait once, starts no bed measurement
   for them, runs again when the first wait runs out. Suggestions ("as if ready now") never wait.
   Free-printer notices skip a waiting printer.
5. API: `why: 'together'` with its fields in the schemas, `pnpm api:generate`.
6. Web: the waiting line (en, uk), the setting in the scheduler settings and the location's settings;
   `pnpm i18n:extract`.
7. Heat while waiting: the bed to the lowest candidate temperature through the power budget, homing by
   `homeWhileHeating`, the heat counted as the farm's own (the printer stays ready, the start goes on
   over it); heaters off when the wait ends with nothing to start.
8. `docs/user/{en,uk}/daily-work/scheduler.md` and the settings text, stamp the Ukrainian page.
