# A group chat hears of its own location: plan

Spec: `docs/superpowers/specs/2026-12-22-group-chat-location-design.md`.

## Tasks

Each one starts with its failing test.

1. **The notification knows its locations.** Migration `0168-notification-locations` adds
   `notifications.location_ids uuid[]`, null for the whole farm, and fills it for stored notifications
   about a printer. `FarmNotification.locationIds` in `core/src/hooks.ts`, set in `farm.ts` wherever a
   notification is stored; `announce` takes `about.locationIds` for a print block. The repository, the
   store and the API schema carry it.
2. **The rule.** `channel-kit/src/group-chats.ts`: `groupsFor(event, links)` returns the group chats that
   get a notification, with the fallback of section 3. `Notifier` uses it for notifications and
   announcements, `DayReplies` for danger in place of its own look at the printers.
3. **Visit messages and the morning report.** `routes/visit-messages.ts` skips other locations for a
   group; `routes/chat-reports.ts` reads `locationIds`.
4. **Docs.** `docs/user` in both languages: `daily-work/notification-settings.md` and
   `daily-work/chat-bot.md`. `pnpm docs:schema`, `pnpm api:generate`.

## Checks

The touched tests with one worker under `nice -n 19`, the typecheck of `core`, `db`, `api`,
`channel-kit` and both bots, `pnpm docs:user --check`, `pnpm docs:schema --check`,
`pnpm api:generate --check`.
