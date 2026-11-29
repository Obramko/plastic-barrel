# Wide model and profile dialogs with tabs: design and plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Changing a printer model or a printer profile no longer means scrolling through one narrow
column of more than fifty fields. On a computer the dialog is wide, splits its fields over three tabs
and lays them out in two columns; on a phone it stays one column, with the same tabs.

**Architecture:** Web only. `ModelDialog` and `ProfileDialog` (`packages/web/src/features/models/`) put
the form of an existing model or profile into React Aria `Tabs` inside the wide `Modal`. A small context
in `packages/web/src/ui/FieldGroup.tsx` lets a tab ask the field groups inside it for two columns
without changing the farm and printer settings pages. Adding a model or a profile stays as it is.
Design and plan share this file because the task is small (contributor agent workflow design, "What
can become an issue").

**Tech Stack:** React 19, React Aria Components, Tailwind CSS 4, Lingui, vitest with Testing Library.

**Spec:** this file. Background: the printer model screens of M2.1
(`docs/superpowers/plans/done/2026-10-27-m2-1-printer-models.md`), ADR 0010 for the design process.

**Checked against main at:** `6ca171f`

## Global Constraints

- Write the failing test first, then the code.
- UI work follows ADR 0010 and `AGENTS.md`: if you have the `better-design` MCP, load its form and dialog
  principles before you build and run its review rules on the result. If you do not have it, follow the
  layout in "Design" exactly and review the screens by hand against it. Either way, attach screenshots
  to the pull request (Task 4).
- Use the tokens and classes that exist (`surface`, `bg-surface`, `border-rule`, `desk:` and the page
  tab classes in `packages/web/src/ui/pageTabs.ts`). Add no new colours, sizes or breakpoints.
- Every visible text goes through Lingui. The tab names reuse messages the catalogs already have
  (`Model`, `Profile`, `Maintenance`, `Lights`), so no new Ukrainian text is expected. Run
  `pnpm i18n:extract` and commit what it changes; if a new message appears anyway, its Ukrainian text is
  a question in the issue. The Ukrainian UI uses the formal «ви».
- The farm settings page, the printer settings page and the settings components they share keep their
  look: outside the two dialogs nothing renders differently.
- Examples use cats and cat toys. No Russian. Every commit ends with the `Co-Authored-By` trailer
  (`AGENTS.md`).

## Scope

- `packages/web/src/ui/FieldGroup.tsx`
- `packages/web/src/ui/FieldGroup.test.tsx` (new)
- `packages/web/src/features/settings/BedLevelSettings.tsx` (two class names, Task 1)
- `packages/web/src/features/models/EditTabs.tsx` (new)
- `packages/web/src/features/models/ModelDialog.tsx`
- `packages/web/src/features/models/ProfileDialog.tsx`
- `packages/web/src/features/models/PrinterModels.test.tsx`
- `packages/web/src/i18n/locales/*/messages.po` (through `pnpm i18n:extract` only)
- `docs/superpowers/plans/done/2026-11-03-wide-model-dialogs.md` (the "Rulings" section only)

## What happens today

Measured at `6ca171f` in the Ukrainian UI, desktop window 1864 × 1065, on an existing model with the bed
level check on:

- The dialog is `Modal` without `wide`: `max-w-[30rem]`, 463 px wide, and its content is 4230 px tall,
  more than four screens. It holds 54 controls.
- The form is one column, top to bottom: vendor, model, "Prints from", nozzle variants, the bed (about
  530 px together); the "Own settings" group with cooling and the offline delay (322 px); the
  "Maintenance" group around the "Bed level" group (1770 px); the "Light settings" group (1138 px); the
  "Lights" section with the model's lights (160 px); Cancel and Save.
- Widening the same column to 60rem changes little (the "Maintenance" group drops to 1664 px), because
  each field is narrow and sits alone on its line.
- The profile dialog is the same with its own first fields (name, nozzle variant, nozzle diameter,
  nozzle type, G-code flavour, an own bed size).
- "Add a printer model" and "Add a profile to …" are short: a new model or profile has no own settings
  yet (`levels === null`), so those groups are not shown.

The owner picked a wide dialog with tabs over a separate page and over two columns without tabs
(2026-11-03, ruling R1).

## Design

Measured on a prototype of this layout in the same window: the first tab fits without scrolling (about
870 px with the footer), "Maintenance" takes about 1040 px instead of 1770.

### When the layout applies

Only to the form of an existing model or profile: `ModelForm` and `ProfileForm` when `levels !== null`.
The add forms (`levels === null`) keep today's narrow dialog with no tabs **[default]**.

### The dialog

- `ModelDialog` and `ProfileDialog` pass `wide` to `Modal` when they show an existing model or profile
  (`max-w-[60rem]`). The title stays "Change {name}".
- The tabs sit under the title, inside the form, in a `Tabs` with a `TabList` of
  `PAGE_TAB_LIST_CLASS` and `Tab`s of `PAGE_TAB_CLASS`. The `TabList`'s `aria-label` is the dialog's
  title, so no new message is needed.
- The tabs, in this order, with the panel content:

  | Tab id | Name (en / uk) | Model dialog | Profile dialog |
  |---|---|---|---|
  | `main` | Model / Модель; Profile / Профіль | vendor, model, "Prints from", nozzle variants, the polygon note, the bed; then the "Own settings" group | name, nozzle variant, nozzle diameter, nozzle type, G-code flavour, "This nozzle has its own bed size" and the bed; then the "Own settings" group |
  | `maintenance` | Maintenance / Обслуговування | the "Bed level" group (`BedLevelSettings`) without the `MaintenanceGroup` around it: the tab names it | the same |
  | `lights` | Lights / Світло | the "Light settings" group, then the "Lights" section (`LightsBlock`) | the same |

- The dialog opens on `main` each time. The selected tab is local state of the form, not part of the
  URL **[default]**.
- Every `TabPanel` has `shouldForceMount`, so all fields stay in the form whichever tab is shown, and
  the class `data-[inert]:hidden` hides the inactive ones. React Aria makes inactive force-mounted
  panels inert. The panels keep `PAGE_TAB_PANEL_CLASS` and add `desk:min-h-[40rem]`, so the dialog
  does not jump in height when the tab changes; on a phone the height follows the content
  **[default]**.
- One Save for all tabs, as today **[default]**. Cancel, Save and the error alert stay below the tabs in a footer
  that stays in sight while the panel scrolls:
  `sticky bottom-0 -mx-4 -mb-4 border-rule border-t bg-surface px-4 py-3 desk:-mx-6 desk:-mb-6 desk:px-6`.
  The error alert, when there is one, sits in the footer above the buttons.

### Two columns

- On `desk` and wider every panel lays its fields out in two equal columns with
  `grid items-start gap-x-8 gap-y-4 desk:grid-cols-2`. Below `desk` it is one column, as today.
- `main` panel, model: vendor | model; "Prints from" | nozzle variants; the polygon note, the bed
  (`BedFields` in one wrapper) and the "Own settings" group each span both columns
  (`desk:col-span-2`).
- `main` panel, profile: name | nozzle variant; nozzle diameter | nozzle type; G-code flavour | empty;
  the checkbox, the bed and the "Own settings" group each span both columns.
- Inside a group: add to `packages/web/src/ui/FieldGroup.tsx`

  ```tsx
  /** Whether the field groups inside lay their fields out in two columns on a computer. */
  const FieldColumnsContext = createContext(false);

  /** Asks the field groups inside for two columns of fields on a computer, one on a phone. */
  export function FieldColumns({ children }: { children: ReactNode }) {
    return <FieldColumnsContext value={true}>{children}</FieldColumnsContext>;
  }
  ```

  `FieldGroup` reads the context. When it is true, the `fieldset` takes
  `m-0 grid min-w-0 items-start gap-x-8 gap-y-4 border-0 p-0 desk:grid-cols-2` instead of its flex
  column, and its description paragraph adds `desk:col-span-2`. `FieldGroup` provides `false` to its
  own children, so a group inside a group (both ends of a range, for example) stays one column.
  Without `FieldColumns` nothing changes.
- Each panel's content is wrapped in `FieldColumns`.
- Full width inside the "Bed level" group: the "unavailable" status line and the measurement command
  field. In `BedLevelSettings.tsx` add `desk:col-span-2` to the `div role="status"` and to the outer
  element `CommandField` returns. In a flex column the class does nothing, so the other pages do not
  change.
- Fields keep their own widths; a cell is not stretched to fill its column.

### A field that fails on another tab

The measurement command in "Maintenance" can be invalid, and Save can be pressed on any tab. The
browser then refuses the submit and fires `invalid` on that field, which is hidden. Handle it on the
form:

- `invalid` does not bubble, so listen in the capture phase: `EditTabs` puts a native listener on its
  root element (`ref` and `addEventListener('invalid', handler, true)` in an effect, removed on
  unmount). For the first `invalid` event of a submit it finds the panel of the field
  (`closest('[data-edit-tab]')`; each `TabPanel` gets `data-edit-tab={id}`), selects that tab, and
  focuses the field once the panel shows (`requestAnimationFrame`). Later events of the same submit
  are ignored; the "first" flag resets on the next frame.
- The field's own error text shows as it does today. Opening the tab of the invalid field is a
  **[default]**.

### `EditTabs`

Put the tab list, the panels and the footer in one component in
`packages/web/src/features/models/EditTabs.tsx`, used by both dialogs:

```tsx
export interface EditTabsProps {
  /** The dialog's title, read as the name of the tab list. */
  label: string;
  /** The name of the first tab: "Model" or "Profile". */
  mainLabel: string;
  main: ReactNode;
  maintenance: ReactNode;
  lights: ReactNode;
  /** Cancel, Save and the error, kept in sight under the panels. */
  footer: ReactNode;
}
```

`EditTabs` owns the selected tab and the `invalid` listener; the forms keep their values, as today,
and only hand over the four parts.

### Phones

Below `desk` the modal is a full-width sheet from the bottom, as today. The tab list scrolls sideways
when it does not fit (`PAGE_TAB_LIST_CLASS` already does), the fields form one column and the footer
stays at the bottom of the sheet.

## Tasks

### Task 1: Two columns in a field group, on request

**Delegate:** sonnet — a context and two class names, with tests that pin both layouts.

**Files:**
- Modify: `packages/web/src/ui/FieldGroup.tsx`, `packages/web/src/features/settings/BedLevelSettings.tsx`
- Test: `packages/web/src/ui/FieldGroup.test.tsx` (new)

- [ ] **Step 1:** Write `packages/web/src/ui/FieldGroup.test.tsx` with
  `it('stays one column outside FieldColumns')` (the `fieldset` has the classes `flex` and `flex-col`
  and not `grid`), `it('lays its fields out in two columns inside FieldColumns')` (the `fieldset` has
  `grid` and `desk:grid-cols-2`, and the description paragraph has `desk:col-span-2`) and
  `it('keeps a group inside a group in one column')` (the inner `fieldset` inside `FieldColumns` has
  `flex-col`, not `grid`). Query by role `group` and the legend text, for example "Cat toys" and
  "Feather clips".
- [ ] **Step 2:** Run `pnpm exec vitest run packages/web/src/ui/FieldGroup.test.tsx`. Expected: the two
  `FieldColumns` tests fail (`FieldColumns` is not exported).
- [ ] **Step 3:** Implement "Two columns" for `FieldGroup` and the two `desk:col-span-2` in
  `BedLevelSettings.tsx`.
- [ ] **Step 4:** Run the test file again, then
  `pnpm exec vitest run packages/web/src/features/settings`. Expected: everything passes.
- [ ] **Step 5:** Commit: `feat(web): let field groups use two columns on request`.

### Task 2: The model dialog with tabs

**Delegate:** strong — the tabs, the forced panels, the invalid-field handling and the unsaved changes
guard have to work together, and the existing tests move.

**Files:**
- Create: `packages/web/src/features/models/EditTabs.tsx`
- Modify: `packages/web/src/features/models/ModelDialog.tsx`
- Test: `packages/web/src/features/models/PrinterModels.test.tsx`

- [ ] **Step 1:** In `PrinterModels.test.tsx`, add tests next to the model dialog's tests (the setup
  of the file opens an existing model as the current tests do):

  - `it('splits an existing model over three tabs and opens on the first')`: the dialog has tabs
    "Model", "Maintenance" and "Lights" in that order, "Model" is selected, and its panel holds the
    "Vendor" field and the "Own settings" group.
  - `it('shows the bed level check under Maintenance and the light settings under Lights')`: after a
    click on each tab, its panel holds the "Bed level" group, or the "Light settings" group and the
    "Lights" heading. The inactive panels carry `data-inert`.
  - `it('saves the fields of every tab with one Save')`: change cooling on "Model", turn the bed level
    check on under "Maintenance", press Save on "Maintenance"; expect one `PATCH` of the model and one
    `PUT` of its settings holding both values, as the current save tests check them.
  - `it('opens the tab of an invalid field when Save is pressed elsewhere')`: type an invalid
    measurement command under "Maintenance" as the current invalid-command test does, go to "Model",
    press Save; expect "Maintenance" selected, the command field focused, its error shown, no request
    sent and the dialog open.
  - `it('keeps the add dialog narrow and without tabs')`: "Add model" opens a dialog with no `tablist`.

  Move the current tests that look for the "Maintenance" group (`getByRole('group', { name: 'Maintenance' })`)
  to click the "Maintenance" tab and look for the "Bed level" group in its `tabpanel`. Tests that look
  for "Own settings" or "Light settings" click their tab first. Do not weaken what they check.
- [ ] **Step 2:** Run `pnpm exec vitest run packages/web/src/features/models/PrinterModels.test.tsx`.
  Expected: the new tests and the moved ones fail; the profile tests still pass.
- [ ] **Step 3:** Write `EditTabs` and use it in `ModelForm` when `levels !== null`, with the layout of
  "Design". Pass `wide` to `Modal` in `ModelDialog` for an existing model.
- [ ] **Step 4:** Run the same file. Expected: every test passes, the guard against closing with
  unsaved changes included.
- [ ] **Step 5:** Run `pnpm --filter @plastic-barrel/web typecheck` and `pnpm lint`. Expected: no
  errors.
- [ ] **Step 6:** Commit: `feat(web): put an existing model's settings in tabs`.

### Task 3: The profile dialog with tabs

**Delegate:** sonnet — the same shell as Task 2 on the second dialog.

**Files:**
- Modify: `packages/web/src/features/models/ProfileDialog.tsx`
- Test: `packages/web/src/features/models/PrinterModels.test.tsx`

- [ ] **Step 1:** In `describe('a profile’s own settings', ...)` add the counterparts of Task 2's first
  four tests with the tabs "Profile", "Maintenance" and "Lights", and move the existing profile tests
  that use the "Maintenance" group as in Task 2. The test "is not offered while the profile is being
  added" also expects no `tablist`.
- [ ] **Step 2:** Run the file. Expected: the new and moved profile tests fail.
- [ ] **Step 3:** Use `EditTabs` in `ProfileForm` when `levels !== null`, with the profile layout of
  "Design", and `wide` in `ProfileDialog` for an existing profile.
- [ ] **Step 4:** Run the file, then `pnpm i18n:extract` and `pnpm i18n:check`. Expected: every test
  passes and the catalogs are complete.
- [ ] **Step 5:** Commit: `feat(web): put an existing profile's settings in tabs`.

### Task 4: Look at it

**Delegate:** sonnet — running the app and taking screenshots.

- [ ] **Step 1:** Run `pnpm db:up`, `pnpm dev:server` and `pnpm dev:web`, add a model with a profile by
  hand (cats: vendor "Whiskers Works", model "Mittens 220", profile "Mittens 0.4"), and open "Change"
  on each.
- [ ] **Step 2:** Take screenshots of every tab of both dialogs at 1440 × 900 and at 390 × 844, in
  English and in Ukrainian, with the bed level check on. Check against "Design": two columns on the
  wide window, one on the narrow one, the footer in sight while a long tab scrolls, no horizontal
  scroll on the phone, the dialog keeping its height between tabs on the wide window.
- [ ] **Step 3:** With the `better-design` MCP, run its review rules and its spacing check on the
  rendered dialogs and fix every critical and serious finding. Without it, write in the pull request
  which points of "Design" you checked by hand.
- [ ] **Step 4:** Run `pnpm check`. Expected: it passes.
- [ ] **Step 5:** Attach the screenshots to the pull request; do not commit them.

## Review Focus

- The farm settings page and the printer settings page look exactly as before: `FieldColumns` is used
  only in the two dialogs, and the two `desk:col-span-2` do nothing in a flex column.
- All panels stay mounted, so Save sends every tab's values and an invalid field on a hidden tab blocks
  the submit and is shown.
- Keyboard: the tab list works with the arrow keys, Tab moves from the tab list into the panel, and the
  footer buttons are reachable from every tab.
- The add dialogs are unchanged.

## Rulings

- **R1.** A wide dialog with tabs, not a separate page and not two columns without tabs. Owner,
  2026-11-03, while planning this task.
- **R2.** Three tabs: the first one ("Model" or "Profile") also holds the two own timing settings,
  because a tab of its own for two fields is not worth a click. **[default]**

The owner confirmed every **[default]** in this file on 2026-11-03.

The pull request adds its own rulings here, each with a link to the owner's comment when it records a
decision.

Taken by the agent that built issue #99 on 2026-11-14 while the owner was away; they wait for the
owner's review of the pull request:

- **R3.** The "Service files" settings, added to both dialogs by #182 after this plan was written, get a
  fourth tab of their own between "Maintenance" and "Lights": the order the printer settings page uses.
  The tab shows them without their own heading (`withoutTitle`), as that page does. On the first tab
  they would have more than doubled its length. **[default]**
- **R4.** The add dialogs are narrow again (`max-w-[30rem]`). #182 had made both dialogs `wide` for
  every case; "When the layout applies" keeps the add forms in the narrow dialog. **[default]**
- **R5.** Thumbnail sizes that do not parse block the save without a browser `invalid` event, so the
  form opens the "Service files" tab itself before it refuses, and the field's own error shows there.
  **[default]**
