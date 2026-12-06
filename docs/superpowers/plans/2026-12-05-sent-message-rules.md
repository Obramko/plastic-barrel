# Rules for messages a channel already sent (P16, 12.4af): plan

> **For agentic workers:** one session, one branch, one pull request. Failing test first for every step.

**Goal:** a farm, or a person for their own chat, can choose that the bot removes the messages it sent
once nothing in them waits for a person, so a chat shows only what still needs someone.

**Spec:** notification cleanup design, section 1.4 (`docs/superpowers/specs/2026-10-30-notification-cleanup-design.md`),
which this piece extends; backlog item {12.4af} in the main spec.

## Decisions (owner, 05.12)

1. `closedMessages` gets a third value, `remove`, next to `leave` and `mark`. The default stays `leave`.
   Scopes stay farm and user: a private chat follows its person, a group chat the farm.
2. `remove` applies to every shelf, Now included. The owner of a farm decides; a stopped print is not kept
   back. In a message with several lines, a line whose notification closed leaves the message; once
   every line closed, the message is deleted.
3. Messages that carry nothing to close ("back online", free printers, a trace of a button, a visit that
   is over, a farewell, an answer to a command) are deleted 24 hours after they were sent. There is no
   field for the 24 hours. Telegram lets a bot delete its own messages for 48 hours, so 24 fits.

## Decided here

- A message whose notifications are all closed, or of kinds that never close, counts as carrying nothing
  to close. One with a notification still open of a kind that closes (`CLOSING_KINDS`) stays, whatever
  its age; one whose notifications the sweep cannot see (older than the last 500) stays too.
- A visit message stays while its visit is current (`planned`, `time_to_go`, `on_the_way`,
  `postponed`).
- The newest day head of a chat stays; older heads go after 24 hours like the rest, with their replies.
- In `remove` a Now message that closed is not joined again by a warning that comes back: it gets a new
  message.
- A delete the channel refuses because the message is gone or too old is recorded as removed and not
  tried again.

## Steps

1. Core: `CLOSED_MESSAGES = ['leave', 'mark', 'remove']`; settings test.
2. Notifier (`packages/channel-kit/src/notifier.ts`): option `remove(address, ref)`; in a `remove` chat
   an edit leaves closed lines out and a message with every line closed is deleted and recorded as
   removed; a removed message is never edited or joined again. Tests in `notifier.test.ts` of
   `ext-telegram`, which drives the notifier through the fake Telegram.
3. Sweep (`packages/channel-kit/src/sweep.ts`): every 10 minutes reads the record (`editable`), the
   links and, when a candidate carries notifications, `GET /api/notifications?limit=500`; deletes what
   the rules above allow in chats whose `closedMessages` is `remove`. Tests with a fake record and
   links.
4. Wiring: Telegram (`deleteMessage`, `isHead`) and Google Chat (`chat.delete`, the head ref) give the
   notifier `remove` and start a sweep; stopped with the rest.
5. API descriptions of `closedMessages` (settings, channel links), `pnpm api:generate`.
6. Web: the third choice "Remove" in Farm > General and in What and when; help text says what goes when;
   `pnpm i18n:extract`, Ukrainian.
7. Docs: notification cleanup design 1.4, {12.4af} in the main spec, `docs/user/*/daily-work/notification-settings.md`
   and the chat bot page; stamp the Ukrainian pages; retake `notification-settings`.
