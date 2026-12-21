# AI part suggestions for a file's objects: design

Agreed with the owner on 2026-12-22. **[owner]** marks the owner's decisions, **[default]** the calls
made while writing this down. It builds on AI connections and uses from
`2026-12-21-colour-suggestions-design.md` and on object memory from the M2b spec, section 2.4.

## Why

The farm remembers which part a person confirmed for an object's name and proposes it on every plate
from then on. A name it never saw gets a cleaned-up copy of itself as a new part: `lid_v2_final.stl`
becomes "Lid v2 final". A person then renames it, picks the part it really is, or says it is not a part.

On the owner's farm the remembered names cover all but the first sight of an object. In its whole
history no unknown name belonged to a part that already existed; every one was a new part or not a part.
The owner still wants the hints, for all three answers. **[owner]**

## What the AI may answer

For an object the farm does not know, one of: **[owner]**

- an existing part, for a name such as `Wand_Handle_v3` where the farm knows `Wand_Handle_v2`;
- a name for a new part, in the way the farm names its parts;
- not a part, for a calibration tower or a printer's own spare part.

It may also say nothing. A hint is a guess: it is marked as the AI's, it changes no field by itself, and
a person links the file as before. **[owner]**

## In the dialog

**Link the file**, section **Which part is each object**: **[owner]**

```
Which part is each object
[Ask AI]

WAND_HANDLE_V3.stl  →  [New part…                    ▾]
                       [WAND HANDLE V3                ]
                       AI suggests: Wand handle   [Use it]
```

- **Ask AI** is there when a connection serves part suggestions and the file has an object the farm does
  not know. The farm asks only when a person presses it. **[owner]**
- While it waits, the line beside the button says "AI is thinking… 3 s". The dialog stays usable. After
  60 seconds, or an error, the line says why there is no answer, and the button asks again. **[default]**
- A hint is a line under the row's field. **Use it** puts it into the field; nothing else does.
  **[owner]** A row whose field already says the same shows the hint without the button. **[default]**
- An asked row the AI had no answer for says "AI has no suggestion". **[default]**
- Two rows that take the same new name are one new part, as in the farm's own proposal. **[default]**
- Closing the dialog drops the request.
- A file without named objects has no button: there is no name to ask about. **[default]**

## What is sent

Always, because there is no hint without them:

- the names of the file's objects the farm does not know, and how many there are of each;
- the names of the farm's active parts.

Each farm decides on the rest, one tick box each. **[owner]**

- `file_name`: the file's name. An exporter may call every object `Model`, and only the file says it is
  a lid.
- `product_names`: the products each part belongs to, which tell one "Body" from another.
- `confirmed_objects`: the object names people already linked to each part or marked as not a part, which
  show how the farm names its parts.

The boxes are in the dialog that turns the use on, ticked at first, so a person sees them before
anything is sent. **What is sent** under the use opens the same dialog later. **[default]** The API takes
the list of what may be sent. A use that never got a list sends only what it must, and an extra added in
a later release stays off until someone ticks it. **[default]**

Never sent: the gcode, the picture, the project, the slicer's project name, plates, orders, printers and
people. A file's or part's name may still contain any of these; the farm sends names as they are.

## The request

- The server decides which objects it asks about: those whose entry in the refreshed proposal is a new
  part. Objects with the same proposed name are one question. At most 100 questions go into one request.
  **[default]**
- Parts go by a number valid in that request only (`p1`), so two parts with one name stay apart.
- Up to five confirmed object names per part, and up to 30 of those that are not a part. **[default]**
- The answer is JSON. The farm drops an unknown part number, an object it did not ask about and an empty
  name. A new name that equals one active part's name is that part; one that equals several is dropped.
  **[default]**

## API

- `POST /api/uploads/{id}/part-suggestions`, permission `files.confirm`. Answers `ai` (`not_used`,
  `answered` or `failed`, with the connection and the reason) and `suggestions`, each with its `objects`,
  a `kind` (`part`, `new_part`, `not_a_part`, `none`), `partId` and `newPartName`. 409 `upload_decided`
  for an upload that no longer waits.
- `GET /api/uploads/{id}` gains `partSuggestionsBy`: the connection that serves the use, or null.
- `GET /api/settings/ai-uses` gains `extras` (what the use may send besides the necessary) and `sends`
  (what the farm allowed). `PUT /api/settings/ai-uses/{use}` takes `sends`; left out, it stays as it was.

## Where the code goes

- `core`: `ai/uses.ts` gets `part_suggestions` with its extras; `printing/part-prompt.ts` holds the
  prompt, the parsing and the guard.
- `db`: `ai_uses.sends`, a text array, empty by default.
- `api`: the route beside the other upload routes; the connection as for colours.
- `web`: the button and hints in `LinkFileDialog.tsx`, in a file of their own as far as it goes; the tick
  boxes in `AiConnections.tsx`.

## Not here

- Hints for the plate. The farm matches plates by their parts, so a right part gives a right plate.
- Asking before a person opens the file.
- Sending the picture of the plate.
