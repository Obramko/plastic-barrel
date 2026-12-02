# Clear a plate and send the printer to repair: design

Status: designed with the owner on 2026-12-01 and 2026-12-02. Not built.

Decisions the owner made are marked **[owner]**. Calls the design session made alone are marked **[default]**
and listed in section 11, so the owner can check them while reading.

Related designs: the main design (`2026-10-25-farm-manager-design.md`), queues and clearing
(`2026-11-07-m2c-queues-design.md`: clear outcomes, service files, the "Repair" file), printer control
(`2026-11-15-printer-control-design.md`), notifications and the chat bots.

## 1. Why

On 1 December a worker cleared a printer whose nozzle had clogged, chose "All rejected", and the scheduler gave
the printer its next plate. For ordinary rejects that is right: a failed plate usually says nothing about the
printer. But a person who sees the printer is broken needs one step that says "every part is rejected, and the
printer goes to repair", so the scheduler never hands it another plate.

Today the same result takes two steps in the right order (switch the printer out of service, then clear), and in
the wrong order the scheduler can start the next plate in between.

Example used throughout: Whiskers' nozzle clogged in the middle of a plate of six laser mice. Murka, a worker,
clears the plate.

## 2. Goals and non-goals

Goals:

- A clear outcome "repair, all rejected" everywhere a plate is cleared: the printer page, the farm page rows,
  the walk, the kiosk, the Telegram and Google Chat bots, and the printer's own screen.
- A partial reject can send the printer to repair too, so good parts on the plate are not lost **[owner]**.
- The person can say what happened, from a short list, or skip it **[owner]**.
- The farm records who sent the printer to repair, when and why, shows it until the printer is back, and tells the
  people who manage printers.

Non-goals:

- No new printer state. Repair is the existing mode `out_of_service` (section 3).
- No change to plain "All rejected": it still leaves the printer in work.
- No repair statistics or reports in this design; the stored reasons make them possible later.
- The batch "All N cleared" on the farm page stays all-good (section 6.3).

## 3. What "repair" means

Repair is the printer mode `out_of_service` **[default]**, which already does what is needed:

- the scheduler and the player skip such a printer, and nothing starts on it (`start-options.ts`,
  `free-printers.ts`, `visit.ts`);
- leaving it for Auto or Manual latches "needs a check" with the reason `left_out_of_service`
  (`printer.ts`, `setMode`);
- the printer's screen file "Repair" sets it (`service-files.ts`).

What is new is what the mode remembers while it is on (section 4) and how the mode is reached together with the
clear.

## 4. What is recorded

Every switch to `out_of_service` records who did it and when, whatever the path (mode button, screen file,
clear) **[default]**. A switch made through one of the new clear choices also records
the reasons.

Reasons are a fixed, translated list in the app, chosen with checkboxes; any number of them, none at all is fine
**[owner]**. The list, in this order **[owner]**:

| Key | English | Ukrainian |
|---|---|---|
| `clogged_nozzle` | Clogged nozzle | Забилось сопло |
| `adhesion` | Adhesion problem | Проблема адгезії |
| `extruder` | Extruder problem | Проблема екструдера |
| `mechanical` | Mechanical problem | Механічна проблема |
| `heating` | Heating | Нагрів |
| `sensor_or_probe` | Sensor or probe | Датчик або щуп |
| `other` | Other | Інше |

"Other" opens a one-line text field for a note **[owner]**. The English labels are a **[default]**; the owner
settled the Ukrainian ones.

The list is in the code, not in settings **[owner]**. If many repairs end up as "Other" with the same note, the
list changes in code.

Storage is left to the builder, with two constraints: the reasons are stored as keys (so a label can be renamed),
and the record of one repair stays in the printer's history after the printer comes back.

## 5. The new clear choices

Two outcomes join `ClearOutcome`, each clearing the plate and switching the printer to `out_of_service` in one
step, so no scheduler pass can start a plate in between **[default]**:

- **Repair, all rejected**: every part on the plate is rejected, as `all_rejected` does.
- **Rejects counted, to repair**: the counted rejects, as `{ rejects }` does, then repair **[owner]**.

Both take optional reasons and a note. The clear and the mode switch are one change for the farm: if the clear is
refused (`stale_clear`, `reject_above_yield`, a plate in use), the mode stays as it was.

A plate that waits after a failed or cancelled print lands no parts. There the menu offers **Cleared, to repair**
instead of "Repair, all rejected" **[default]**; it clears the plate and sends the printer to repair with the same
reasons.

Permissions **[default]**: the clear needs `printers.operate` (as every clear) and `prints.reject` for the rejects
part (as "All rejected" and counted rejects). Switching the mode already needs only `printers.operate`, and the
kiosk may do it. A person without `prints.reject` gets **Some rejected, to repair**: the plate is cleared as
`some_rejected` (someone counts later) and the printer goes to repair.

## 6. Where it appears

### 6.1 The printer page, the walk and the farm page rows

All three use `ClearButton` (`packages/web/src/features/printing/ClearButton.tsx`). Its menu gets
**Repair, all rejected…** after "Some rejected…" **[default]**, with the `Construction` icon the app uses for
"out of service". It opens a dialog:

- title "Whiskers to repair", one line saying what happens: "All 6 laser mice go to rejects and Whiskers leaves
  work";
- "What happened · optional" with the seven checkboxes as a list, one per row, 44 px tall **[owner]** (the owner
  chose checkboxes over tag chips: they are the existing `Checkbox`);
- the note field under the list when "Other" is ticked;
- "To repair" (brass) and "Back".

The count dialog of "Some rejected…" gets a second way to finish: next to "Save rejects" a **Save, to repair**
button that leads to the same reasons step **[owner chose the partial case; the button form is the default here,
matching the bots in 6.4]**.

The menu look of the printer page was not drawn in the session; the builder renders it per the style guide and
the owner reviews it before merge.

### 6.2 The kiosk

The kiosk's printer view uses `PlateClearPanel` and `ClearButton`, so it gets the same menu and dialog. The
dialog rises from the bottom on the kiosk and phone like every dialog.

### 6.3 Batch clearing on the farm page

"All N cleared" in `NeedsYou.tsx` clears every plate in the group as good. It gets no repair choice **[default]**:
repair is about one printer, and every row in the group already has its own `ClearButton` with the full menu.

### 6.4 Telegram and Google Chat

Agreed on rendered mockups **[owner]**:

- Under "Whiskers: print done", the buttons are **✅ Cleared · 🔁 Cleared, repeat · 🗑 Rejects…**.
- "Rejects…" shows **❌ All rejected · ◐ Some rejected**, then a row **🔧 Repair, all rejected**, the part
  counters, and **✅ Done · 🔧 Done, to repair**, then **↩ Back**. The owner rejected a "To repair: no/yes" toggle
  as unclear; the second Done button replaces it.
- Both repair buttons replace the keyboard with the seven reasons, two per row, "Other" on its own row, then
  **✅ Done · ↩ Back**. A press ticks or unticks a reason ("✓ Clogged nozzle"). Done with nothing ticked is fine.
- Ticking "Other" makes the bot ask for the note: "Write what happened to Whiskers in your next message." The next
  text message in that private chat becomes the note. Then the bot answers what it recorded: "Cleared, all parts
  rejected. Whiskers is in repair: clogged nozzle, cracked fan duct."
- Google Chat shows the reasons as one dialog with checkboxes and a text field, like the app.

Icons on bot buttons **[owner]**: Telegram has only text on inline buttons, so the icons are emoji at the start of
the label; Google Chat buttons carry a Material icon. The icons go on every clearing button in both bots, not only
the new ones.

Callback data stays within Telegram's 64 bytes: the reasons step keys a toggle by the reason's index in the list,
as the counters key a part by index today **[default]**.

### 6.5 The printer's own screen

A new service file and macro **Repair, all rejected** (`Ремонт, усе в брак`) **[owner]**, so it sorts next to
"Repair" in the printer's file list. Service action `repair_all_rejected`, macro `PB_REPAIR_ALL_REJECTED`.

- With a plate waiting: clears it as all rejected and sends the printer to repair, recording who (the printer)
  and when, with no reasons.
- With nothing waiting: sends the printer to repair, as "Repair" does **[default]**.
- "Repair" itself is unchanged: out of service, the plate untouched **[owner]**.
- The thumbnail is the wrench on grey that "Repair" has, with the cross of "All rejected" **[default]**. Whether the
  file is on by default follows "All rejected" **[default]**.

## 7. Notification

A new notification kind, **sent to repair**, quiet (no sound, held by quiet hours), routed to people with
`printers.manage` **[owner]**: "Whiskers is in repair: clogged nozzle · Murka, 14:20". It is listed in the
notification settings and can be turned off there. It closes when the printer leaves `out_of_service`. A switch
from the mode button raises it too, without reasons **[default]**.

## 8. Coming back

As today **[owner]**: a person switches the mode to Auto or Manual, the printer latches "needs a check"
(`left_out_of_service`) and nothing starts until someone marks it checked. New: the check line says what the
repair was for, "After repair: clogged nozzle · Murka, 14:20", so the person checking knows what was fixed. The
repair line leaves the tile; the history keeps it.

## 9. What people see meanwhile

- The farm tile and the printer page show the out-of-service state as today, with one more line: the reasons
  and the note, who and when ("In repair: clogged nozzle · Murka, 14:20") **[default]**.
- The printer's history shows the clear with its outcome ("Repair, all rejected · Murka") and the switch to repair
  with its reasons **[default]**.
- The scheduler's decision log needs nothing new: it already says a printer out of service was skipped.

## 10. Related change: hide "Cleared, repeat" when the farm starts the next plate

Agreed in the same session **[owner]**. "Cleared, repeat" is hidden wherever plates are cleared (the app, the kiosk,
the bots) when the farm itself starts this printer's next print: the printer is in Auto, auto starts are on, and
its queues give it a plate now or once their conditions allow. That is exactly when the printer's name shows the
`Automatic` mark (`ModeMark`, style guide "Icons"). With empty queues or no active plate the mark is `Tools`, and
the button stays. The screen file "Cleared, repeat" stays, since files follow the printer's settings, not the
moment **[default]**.

## 11. Calls made without the owner

- Repair is the existing `out_of_service` mode, not a new state (3).
- Every switch to repair records who and when, whatever the path (4).
- Clear and mode switch are one atomic change; a refused clear changes nothing (5).
- "Cleared, to repair" after a failed or cancelled print (5).
- Permissions as for today's clear and reject; "Some rejected, to repair" without `prints.reject` (5).
- The "Save, to repair" button in the app's count dialog, mirroring the bots (6.1).
- No repair choice in the batch "All N cleared" (6.3).
- The new screen file with nothing waiting acts like "Repair"; its thumbnail and default (6.5).
- The mode button raises the notification too, without reasons (7).
- The repair line on the tile and the entries in history (9).
- "Cleared, repeat" stays on the screen file list (10).
- English labels of the reasons (4).

## 12. Left to the builder

- Storage of who, when, reasons and note, and its migration with `describeTable`.
- The API shape of the new outcomes in `POST /api/printers/plate-cleared` and the channel clear route.
- Rendering the app menu and dialog per the style guide, both languages, and the owner's review of it.
- User documentation in `docs/user/` (clearing, the printer's screen files, notifications) in English and Ukrainian,
  with retaken shots.
