# Move with camera Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan
> task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A full-page dialog on a printer's Control tab with the camera's picture and the movement controls
together, and moves that answer once the head has arrived.

**Architecture:** The Moonraker adapter ends every move and forced move with `M400`, so the existing routes
answer after the motion. In the web app one hook, `useMotion`, holds the person's own motion for the tab and
the dialog, and the axis pad moves out of `ControlTab.tsx` so both draw the same one. The dialog reuses
`CameraView` (layout `slide`), `LightControl`, `EmergencyStop` and the heater rows.

**Tech Stack:** TypeScript, Fastify, React with React Aria Components, Tailwind tokens, TanStack Query, lingui,
vitest with Testing Library, the Moonraker simulator.

**Spec:** `docs/superpowers/specs/2026-12-22-move-with-camera-design.md`. Numbers in braces, such as {12}, are
its decisions.

## Global Constraints

- The button reads **Move with camera…**, in Ukrainian «Рух з камерою…»; the title is "Movement: Luna".
- The dialog fills the page on every screen; there is no setting for its size.
- No new route, field, permission or table. Only API descriptions change.
- A kiosk never has the button. The person needs `printers.control`.
- `M400` passes the write guard only as the last line of a move or a forced move.
- No system time in package sources: `useClock` or a timer. Colours come from `tokens.css`.
- Texts are translated while rendering; the Ukrainian ones use «ви». No Russian. Examples are cats and cat toys.
- Each commit ends with `Co-Authored-By: Claude <noreply@anthropic.com>`.
- Run only touched tests: `nice -n 19 pnpm exec vitest run <file> --maxWorkers=1`. The coordinator runs the full
  `pnpm check`.

## Review Focus

1. A heater is set while the head moves: the arrows stay blocked until the move ends, although the heater's
   answer clears `request.pending`. (Task 2)
2. The dialog closes in the middle of a move: the tab's arrows still wait for it. (Task 3)
3. A move fails, for example out of range: the arrows come back, the printer's own words show, and a failed
   forced move adds nothing to the sum. (Tasks 2 and 3)
4. A poll says `action_in_progress` because of the person's own move: no warning flashes, also between the end of
   the move and the next poll. (Task 2)
5. The camera is hidden or removed while the dialog is open: the dialog and its emergency stop stay. (Task 3)

---

### Task 1: A move answers once the head has arrived

**Files:**
- Modify: `packages/adapter-moonraker/src/write-guard.ts`, `packages/adapter-moonraker/src/adapter.ts`
  (`move`, `forceMove`), `packages/moonraker-sim/src/sim.ts` (`#runControlLine`)
- Modify: `packages/api/src/routes/printer-control.ts` (descriptions of `move` and `force-move`), then the
  generated `packages/sdk`
- Test: `write-guard.test.ts` and `adapter.test.ts` in the adapter, `packages/moonraker-sim/src/sim.test.ts`,
  `packages/api/src/force-move.e2e.test.ts`

**Interfaces:**
- Produces: `GcodeStep` gains `{ kind: 'wait_moves' }`, whose line is `M400`.

- [ ] **Step 1: Write the failing tests**

```ts
// write-guard.test.ts; `moveLine` is the 10 mm X block, `lines` and `free` those of "a forced move"
it('waits for the end of a move, and nowhere else', () => {
  expect(stepLine({ kind: 'wait_moves' })).toBe('M400');
  expect(() => guard.gcode([moveLine, 'M400'], simba)).not.toThrow();
  for (const sent of [['M400'], ['M400', moveLine], ['G28', 'M400'], [moveLine, 'M400', 'M400']]) {
    expect(() => guard.gcode(sent, simba)).toThrow(WriteRefusedError);
  }
});
// in "a forced move"
expect(() => guard.gcode([...lines('Z', 10), 'M400'], free)).not.toThrow();
expect(() => guard.gcode(['M400', ...lines('X', 1)], free)).toThrow(WriteRefusedError);
// adapter.test.ts: after `move('Z', 10)` on a homed printer, and after `forceMove('Z', 10)`
expect(sim.sentScripts.at(-1)).toBe('M400');
// adapter.test.ts: with `sim.beginLongCommand()`, `move('X', 10)` has not settled;
// after `sim.finishLongCommand()` it resolves
// sim.test.ts: `run('M400')` answers with no error and changes no object
```

- [ ] **Step 2: Run them.** Expected: FAIL, `M400` is unknown to the guard and the simulator.
- [ ] **Step 3: Implement.** In `gcode()`, when the last of several lines is `M400`, check the lines before it as
  a whole: they pass only when `checkForceMove` takes them or they are one line that `MOVE_BLOCK` matches, and
  that line then goes through `checkControlLine`. `M400` alone takes today's path. The simulator's case returns
  `true`.
- [ ] **Step 4: Change both API descriptions.** Add "Answers once the head has arrived." to `move` and "Answers
  once the motors have stopped." to `force-move`. Run `pnpm api:generate`.
- [ ] **Step 5: Run the four test files and `pnpm api:generate --check`.** Expected: PASS.
- [ ] **Step 6: Commit** `feat: answer a move once the head has arrived`.

### Task 2: One motion at a time on the tab and the kiosk

**Files:**
- Create: `packages/web/src/features/control/motion.ts` (`useMotion`)
- Create: `packages/web/src/features/control/blocks.tsx` (`Request`, `BlockProps`, `Refused`, `useRefusal`,
  `useFixed`, moved as they are)
- Create: `packages/web/src/features/control/MovePad.tsx` (`Axis`, `PadButton`, `AxisPad`, `ForceMoveSwitch`)
- Create: `packages/web/src/features/control/HeaterRow.tsx` (moved as it is)
- Modify: `packages/web/src/features/control/ControlTab.tsx`
- Test: `packages/web/src/features/control/ControlTab.test.tsx`

**Interfaces:**
- Produces:

```ts
type MotionKey = 'home' | 'motors_off' | `${Axis}${'+' | '-'}`;
interface Motion {
  /** The person's own motion under way, until the printer's new state is read. */
  moving: MotionKey | null;
  /** The motion has lasted 15 seconds. */
  slow: boolean;
  /** True when it succeeded. Does nothing and gives false while another one is under way. */
  run(key: MotionKey, send: () => Promise<boolean>): Promise<boolean>;
}
function useMotion(printerId: string): Motion;

function AxisPad(props: {
  stepMm: number; isForced: boolean; motion: Motion;
  isRefused: (axis: Axis) => boolean;
  onMove: (axis: Axis, sign: 1 | -1) => void;
  /** `small`: 56 px arrows on a phone, for the dialog. */
  size?: 'full' | 'small';
}): ReactNode;
```

- [ ] **Step 1: Move the shared parts into their files.** No change in behaviour; `ControlTab.test.tsx` passes
  untouched.
- [ ] **Step 2: Write the failing tests**, with a `fetch` whose move answer the test holds:
  - `'takes no second move until the first one ends'`: press X+, then Y+ and Home all axes: one POST to `/move`,
    none to `/home`. Y+ and Home are disabled, X+ has `data-pending`. After the answer Y+ sends.
  - `'keeps the arrows waiting when a heater answers during a move'` (Review Focus 1).
  - `'gives the arrows back after a refused move'`: a 502 `command_failed` shows its `error`, Y+ is enabled
    (Review Focus 3).
  - `'hides the line about another action for the first 15 seconds of an own move'`: the control answer says
    `action_in_progress` on every action. No "Another action is under way" during the move or right after it;
    with fake timers it shows after 15 s, with the restart. Without an own move it shows at once (Review Focus 4).
- [ ] **Step 3: Run them.** Expected: FAIL.
- [ ] **Step 4: Implement.** `run` sets `moving` in a ref and in state, awaits `send`, then awaits
  `queryClient.invalidateQueries({ queryKey: controlKey(printerId) }, { cancelRefetch: false })`, which joins the
  refresh `useControlRequest` has just started, and only then clears `moving`. A timer sets `slow` after 15 000 ms.
  `ControlTab` owns the one `useMotion` and hides its `action_in_progress` line and restart while
  `moving !== null && !slow`. The pressed arrow is `isPending` and never disabled, so it keeps the focus.
- [ ] **Step 5: Run `vitest run packages/web/src/features/control packages/web/src/features/kiosk` and the web
  typecheck.** Expected: PASS.
- [ ] **Step 6: Commit** `feat(web): take one move at a time until the head arrives`.

### Task 3: The dialog

**Files:**
- Create: `packages/web/src/features/control/MoveDialog.tsx`, `MoveDialog.test.tsx`
- Modify: `packages/web/src/features/control/ControlTab.tsx`, `packages/web/src/ui/Modal.tsx`,
  `packages/web/src/styles/app.css` (the variant `beside`)
- Modify: `packages/web/src/i18n/locales/*/messages.po` (`pnpm i18n:extract`, then the Ukrainian texts)

**Interfaces:**
- Consumes: `Motion`, `AxisPad`, `ForceMoveSwitch`, `HeaterRow`, `Refused` from Task 2; `CameraView`,
  `shownCameras`, `cameraSources`, `pictureRatio`, `LightControl`, `LightNote`, `EmergencyStop`.
- Produces: `Modal` gains `full?: boolean` (the whole page, no outer scroll), `note?: ReactNode` (a line under the
  title) and `actions?: ReactNode` (beside the close button).

```ts
interface MoveDialogProps {
  printer: PrinterView; control: ControlView; request: Request; motion: Motion;
  /** What the whole printer refuses now, with the restart; under the arrows. */
  refusal: ReactNode;
  isOpen: boolean; onClose: () => void;
}
```

- [ ] **Step 1: Write the failing tests** in `MoveDialog.test.tsx`, through `ControlTab`:
  - {2}: the button shows with a shown camera and `printers.control`. It is absent with no camera, a disabled one,
    a hidden one, one with no address, without the permission, and on a kiosk.
  - {3} {4} {4a}: it opens during a print with the arrows disabled and the reason shown. The dialog is named
    "Movement: Luna" and has an Emergency stop button. In auto with no print it says "In auto: the first action
    switches it to manual", in manual it does not.
  - {4}: when the next control poll answers 500, the dialog and its emergency stop stay.
  - {7} {8}: Heat is folded with "nozzle 22 °C, bed 22 °C" on its line and shows Set once unfolded. The step is 10
    and forced moves are off again after closing and opening.
  - {9} {10a}: two cameras give a choice above the picture, and one picture at a time. A snapshot camera loads
    again after 1 s.
  - {12a}: with forced moves on, Z+ twice shows "By force: Z +20 mm" in place of the position. A failed one adds
    nothing (Review Focus 3). Home all axes brings the position back, and so does a poll in which the axes became
    homed.
  - Review Focus 2: close during a held move; the tab's Y+ is disabled until the answer.
  - Review Focus 5: render again with the camera hidden; the dialog and the stop stay, without a picture.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement `Modal`'s props and the variant** `beside`: `(min-width: 47.5625rem)` or
  `(orientation: landscape)`.
- [ ] **Step 4: Implement `MoveDialog`.** `ControlTab` mounts it beside its content, so the branch for a failed
  poll does not unmount it, and gives it the last `control.data`. Under the head is a flex column: the picture
  takes the room left, in its own shape, 8 rem at least; the controls keep the height of the step, position and
  arrows and scroll inside. With `beside` it is a grid, `minmax(0,1fr) 19rem`. The light button lies over the
  picture's top right corner; `LightNote` gets its state from `onLight` and stands under the controls. The forced
  sum is rounded to 3 decimals and lists only the axes that moved.
- [ ] **Step 5: Extract and translate.** «Рух з камерою…», «Рух: {name}», «В «Авто»: перша дія переведе в ручний
  режим», «Примусово: {moves}», «Нагрів». Run `pnpm i18n:check`.
- [ ] **Step 6: Run the tests of `features/control`, `ui` and `features/kiosk`, the web typecheck, `pnpm lint` and
  `pnpm colours:check`.** Expected: PASS.
- [ ] **Step 7: Commit** `feat(web): move a printer with its camera in view`.

### Task 4: Check the rendered dialog

**Files:** whatever the check finds in Task 3's files.

- [ ] **Step 1: Run the stand**: the simulator with a camera, a server on its own database, the built web app.
- [ ] **Step 2: Capture** in both languages at 1728, 1440, 390 and 375 px, at 390 × 660 and sideways at 844 × 390:
  idle, moving, printing, forced with a sum, two cameras, a turned camera, a camera that does not answer. At
  390 × 660 the last arrow ends inside the screen without scrolling ({6}).
- [ ] **Step 3: Go through the Review section of `docs/design/style-guide.md`** and fix what it finds.
- [ ] **Step 4: Check the page's size** with `pnpm size:web`. If the printer page is over, load the dialog lazily
  or raise the budget.
- [ ] **Step 5: Commit** the fixes, if any.

### Task 5: Documentation

**Files:**
- Modify: `docs/user/en/daily-work/printer-control.md` and its `uk` twin, `tools/doc-screenshots/shots.ts`,
  `docs/superpowers/specs/2026-11-15-printer-control-design.md` (12.6 points at the new design),
  `docs/architecture.md` if it lists the Control tab's dialogs
- Create: shots `move-with-camera` and `move-with-camera-phone` in both languages

- [ ] **Step 1: Write the section "Move with the camera"**: where the button is, what the dialog holds, that the
  next press waits until the head arrives, that the picture may lag behind the head, and what "By force" means.
- [ ] **Step 2: Take the shots** with `pnpm docs:screenshots --only <shot>`: the two new ones, `printer-control`,
  `printer-control-phone` and `force-move-on`.
- [ ] **Step 3: Stamp and check**: `pnpm docs:user --stamp docs/user/uk/daily-work/printer-control.md`,
  `pnpm docs:user --check`. Expected: PASS.
- [ ] **Step 4: Commit** `docs: explain moving a printer with its camera`.

### Finish

- [ ] One fresh reviewer reads the whole branch; fix what is real.
- [ ] Move this plan to `docs/superpowers/plans/done/`, rebase on `origin/main`, push, open the pull request without
  the label `ready to merge`.
- [ ] Stop the simulator and the server, drop their database, leave a hand-over note in the shared folder.

Not checked by any task: how soon a real printer answers `M400`, and how far a real camera lags.
