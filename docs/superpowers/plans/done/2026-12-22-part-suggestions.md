# AI part suggestions: plan

**Goal:** a person who links a file can ask the AI which part an unknown object is and take its hint.

**Spec:** `docs/superpowers/specs/2026-12-22-part-suggestions-design.md`

**Constraints:** tests first; cat toys in every fixture; run only the touched tests with one worker under
`nice -n 19`; the coordinator runs the full check. The next free migration number at the time of the pull
request (0158 now).

## Review focus

- Nothing optional leaves the farm unless its box was ticked: core test per extra, and an API test that
  reads the request the provider got.
- A use turned on through the API without `sends` sends only the necessary.
- A hint never changes the form before **Use it**, and never lands in a row the person changed meanwhile.
- An invented part number, a name of several parts and an object nobody asked about give no hint.
- Two parts called the same stay apart in the request and the answer.

## Tasks

1. **Core: the use and its extras.** `ai/uses.ts`: `part_suggestions`, `extras`, `isAiUseExtra`.
2. **Core: the prompt.** `printing/part-prompt.ts`: `unknownObjects(objectMap)`, `partPrompt(input)`,
   `parsePartAnswer(text, asked)`, `askForParts(model, input, signal)`; `objectOwnName` from
   `upload-match.ts` for names without the slicer's instance suffix.
3. **DB: `ai_uses.sends`.** Migration, `docs/schema.md`, `uses()` and `setUse()` with the list,
   `connectionFor()` returning it.
4. **API.** `sends` and `extras` on the uses, `POST /api/uploads/:id/part-suggestions`,
   `partSuggestionsBy`; the SDK.
5. **Web: settings.** Tick boxes in the turn-on dialog, **What is sent**, texts per use, the use's name in
   notifications.
6. **Web: the dialog.** `PartHints.tsx` with the hook and the hint line; the button in `LinkFileDialog`.
7. **Trial.** The farm's own prompt over the owner's history with Claude Haiku, outside the repository;
   numbers in the pull request.
8. **Docs.** `ai-connections` and `first-print` in English and Ukrainian, stamps, the shots that change.
