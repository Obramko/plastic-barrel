# Getting the farm ready for a visit: design

Status: designed with the owner on 2026-11-13. Not planned, not built. It is the second part of
`2026-11-13-notifications-design.md` ("the notifications design" below) and is built after it.

Decisions the owner made are marked **[owner]**. Values he did not rule on are marked **[default]** and
listed in section 8.

When a person says they are coming, the farm can save them time: light the printers that wait for them,
and heat the nozzle where a spool has to be changed, so nobody stands at a printer waiting for it to
warm up. The aim is to make the visit easier. It must never cost the person a button or a decision.
**[owner]**

## 1. When preparation starts

- When a person answers "I'm going" or "Going now" to a visit, from a channel or from the app
  (main design 4.8.6a; the notifications design, 5.1). **[owner]**
- When a person does the first thing of a visit without having answered: clears a plate or confirms a
  check on a printer in service. On the farm the notifications design measured, 11 of one person's 29
  visits began that way. **[owner]**
- "I'll go on the next one" starts nothing. Preparation starts when that person answers the later call
  or acts. **[owner]**

When someone else takes over "I'm going", preparation goes on unbroken, for the new person. **[default]**

A plate cleared from the printer's screen names no person. Preparation then uses the farm's values of the
settings in section 6, not a person's.

## 2. When it ends

Preparation ends printer by printer, by what the farm sees. **[owner]**

- A printer leaves once its work is done: its plate is cleared, its check is confirmed, its spool is
  replaced.
- Whatever is left ends 10 minutes after the person's last action at the location. **[default]**
- With no action at all it ends when "I'm going" is taken back or runs out (`onMyWayTimeoutMin`).
- There is no "Done" button. **[owner]**

"On the way" ends at the first recorded visit (4.8.6a), which is when the work begins: on the measured
farm the first plate was cleared a median 2.3 minutes after the answer and the last one up to 16.5
minutes after it. Preparation therefore outlives "on the way".

## 3. Lights

- The lights of the printers of this visit go on: those with a plate to clear, a spool to change, a
  pause to look at or a check to confirm. Printers that keep printing stay dark, so the light shows
  where to go. **[owner]**
- A shared light (camera light design, section 2) goes on when any of its printers is in the visit.
- A printer that joins the visit later gets its light then.
- A printer's light goes off 2 minutes after the printer is done, so nobody is left in the dark with a
  print in their hands. **[default]**

The visit holds a lease of its own on each light, taken by the server as for a picture it takes by
itself (camera light design 4.5). A light stays on while any lease is alive, so giving the visit's lease
back never switches off a light someone watches from a camera page, and a light in manual mode `off`
stays off. **[owner]** for the rule that a light in use elsewhere stays on.

The visit's lease follows the setting `visitLights` of the person on the way, in place of `lightAuto`.
**[default]**

## 4. The nozzle

### 4.1 Which printers

The farm heats the nozzle of a paused printer only when a sensor named a cause that is about filament:
the spool ran out, the filament jammed, or a filament change is due at that pause (M2b design 6.1).
**[owner]**

- A pause without a known cause is never heated from afar. Someone may have paused the printer to work
  at the nozzle with their hands.
- Only the nozzle is heated. The bed has nothing to do with changing a spool, and a bed that cooled during a pause
  is a fault of the printer's own setup, most often its idle timeout. The farm does not make up for it.
  **[owner]**
- Heating starts at once. A nozzle needs a minute or two, about the time a person needs to reach the
  first printer.
- A nozzle whose target already is the printing temperature or above is left alone.

### 4.2 Which temperature

The farm heats to the printing temperature of the print, and takes it from the print's file. **[owner]**

- When a file is uploaded, the farm reads the nozzle temperature the slicer wrote for each filament and
  keeps it with the plate version, as it keeps the bed temperature today. For a print of a known plate
  version the farm uses the value of the filament in the paused slot.
- For a file the farm does not know, it uses the target the nozzle held for the longest time while that
  job was printing.
- When both are known and they differ by more than 15 °C, the lower one is used. A nozzle that is too
  cold only means the person turns it up. **[default]**
- When neither is known, the farm does not heat, and the visit message says the nozzle is cold.
- The target seen at the moment a pause begins is never used. A printer's runout macro may switch the
  heat off before it pauses, and a single reading would then be wrong. **[owner]**

Example. Tiger prints a plate sliced for 220 °C. Its runout macro sets the nozzle to 0 and then pauses.
Ann answers "I'm going"; the farm sets 220 from the plate version, whatever the macro did.

### 4.3 Taking the heat back

The farm remembers the target it found before it heated. Say that was 0 and the farm set 220.

| What happened | What the farm does |
|---|---|
| The person did not come: "I'm going" was taken back or ran out | Sets the target it found |
| The person replaced the spool and resumed | Nothing. The printer prints |
| The person came, cleared plates and did not replace the spool | Sets the target it found, when the visit ends (section 2) |
| The person replaced the spool and has not resumed yet | Nothing, now or later. From "spool replaced" on the heat is the person's |

**[owner]**

Two rules hold in every row.

- The farm never takes heat from a printer that prints. **[owner]**
- The farm sets the target it found only while the job is still paused and the nozzle's target is still
  exactly the one the farm set. A target anyone changed since, at the printer or in the app, is left
  alone. The farm reads the state again right before the command and never sends "all heaters off"
  here.

If a snapshot after such a command shows the printer printing with a nozzle target of 0, the farm sets
the printing temperature again at once and raises a warning. **[default]**

Heating is a write to a printer and passes the write guard like any other.

## 5. What the visit message adds

The visit message of the notifications design (5.6) names what to bring and where a repeat will not
work. When the farm heats a nozzle, the message says so beside that printer: "Tiger: change the spool,
nozzle heating to 220 °C". When it cannot (4.2), it says "nozzle is cold". **[default]**

## 6. Settings

There are two switches and no numbers. **[owner]**

| Setting | Default | Scale | Meaning |
|---|---|---|---|
| `visitLights` | on | farm, user | Section 3 |
| `visitNozzleHeat` | off | farm, model, profile, printer | Section 4 |

- `visitNozzleHeat` is off until the owner of a farm switches it on: it heats hardware from afar. A
  printer model whose own filament change macro heats the nozzle can keep it off.
- How long preparation holds without the person is the existing `onMyWayTimeoutMin`.
- The 10 minutes of section 2, the 2 minutes of section 3 and the 15 °C of 4.2 are constants. They become
  settings only if the farm shows they should.

## 7. What a printer's own setup does

A farm's printers differ in what a pause does to the heat, by their macros:

- some switch the nozzle off after a while and keep the bed hot;
- some keep every heater on for as long as the pause lasts;
- some switch everything off.

Section 4 works with all three, since it compares the nozzle's target with the printing temperature and
never assumes what the printer did. The second kind is what the warning of the notifications design
(7.4) is for.

## 8. Values the owner did not rule on

- 1: a second person's "I'm going" carries preparation on.
- 2: 10 minutes without an action end a visit.
- 3: 2 minutes before a light goes off; the visit's lease follows `visitLights` in place of `lightAuto`.
- 4.2: 15 °C between the file and what was seen.
- 4.3: the warning when a printer prints with a target of 0 after the farm's command.
- 5: the wording beside a printer in the visit message.

## 9. Not in this design

- Heating a bed for any reason.
- Lowering a nozzle's temperature on a long pause. The farm warns (the notifications design, 7.4) and a
  person decides.
- Moving anything on a printer for the person: parking, presenting the plate, homing.
- Lights that show by colour what a printer needs.
