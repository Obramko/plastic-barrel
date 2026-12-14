# No greeting with nothing after it: plan

Spec: `docs/superpowers/specs/2026-12-14-no-empty-greeting-design.md`.

## Tasks

1. **The head by the message's time.** In `packages/api/src/greetings.ts`, add `greetingSentAt`: the
   send time of the visit message that holds the stretch's greeting (the first current message, or the
   call that carried a planned greeting on), null while none does. `GreetingReader.of` in
   `packages/api/src/routes/visit-messages.ts` passes it, or the current time, to `greetingHead`.
   Test first in `greetings.test.ts`.
2. **No planned greeting with nothing in it.** In the visit message feed, a planned item with no visit
   is listed only when its greeting has a block "While nobody was here". Test first in
   `routes/visit-messages-greeting.test.ts`: a person whose stretch begins with no visit and nothing
   open gets no message, and the first planned visit later in the stretch greets, with the head of its
   own time.
3. **The design.** Note the change in section 5.8 and section 12 of
   `2026-11-13-notifications-design.md`.
4. **User docs.** The greeting in `docs/user/en/daily-work/chat-bot.md` and its Ukrainian twin; stamp
   the Ukrainian page.

## Checks

`pnpm exec vitest run packages/api/src/greetings.test.ts packages/api/src/routes/visit-messages-greeting.test.ts`,
the api typecheck and `pnpm docs:user --check`, under `nice -n 19` with one worker.
