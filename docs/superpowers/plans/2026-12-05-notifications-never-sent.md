# Notifications never sent: a walk on the simulator (P31b)

Release plan P31b, release spec section 6 ("Notifications never sent"). The live farm has never created 24
notification kinds. This plan triggers each one on a farm of its own, reads what each channel got, and
fixes what breaks, test first.

## The stand

Nothing here touches the live farm, a real printer or a real chat.

- A database of its own on the development PostgreSQL and a server on its own port.
- Four simulated printers (`MoonrakerSim`) on ports of their own: Whiskers, Mittens, Tom and Felix.
- The Telegram bot against `FakeTelegram`, which records every message, edit, deletion and whether a
  message went out without a sound (`disable_notification`).
- Two people with linked chats: an admin in English and an operator in Ukrainian, who becomes a
  dispatcher halfway so the dispatcher shelf reaches a Ukrainian chat too.
- `closedMessages` on `mark`, so a closing shows as an edit of the sent message.

## Steps

1. For each kind, do what raises it through the API, the slicer address or the simulator, then read
   the record of the fake Telegram and `GET /api/notifications`: the text in both languages, who got it,
   the sound, and how it closes.
2. Kinds on the Log shelf reach no chat by design; for them the check is that the notification exists
   and reads right in the app.
3. Kinds the stand cannot raise without outside services (GitHub's rate limit) or a long setup are
   covered by the tests that already raise them; the pull request says which.
4. For each fault: a failing test, the fix, the test passing.

## Faults found and their fixes

- **Lifting a print block told nobody.** The web app lifted a block with an empty body, and the API
  takes a missing `announce` as "nobody", so `print_block_lifted` was never created from the app. The
  app now sends the block's own announcement choice, as a clearing hold does when it ends.
- **A printer sent out of service closed its notifications as "printer removed".** Closing now has a
  reason of its own, `out_of_service`: "printer out of service" in chats, "Closed: the printer is out
  of service" in the app. A deleted printer still says "printer removed".
- **Two apostrophes in the Ukrainian chat texts.** Eight bot strings used `'` where the others use `’`
  ("зв'язку" next to "зв’язку" in one chat); they now all use `’`.

## Checks

The tests of the touched files, `pnpm i18n:extract` and `pnpm i18n:check`, `pnpm api:generate`,
`pnpm docs:user --check`, and the typecheck of the touched packages. The coordinator runs the full
check.
