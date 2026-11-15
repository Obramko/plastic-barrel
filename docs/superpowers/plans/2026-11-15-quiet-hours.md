# Quiet hours: plan

Spec: `docs/superpowers/specs/2026-10-25-farm-manager-design.md`, 4.8.3a (backlog F166), and the line it
adds to 5.4 of `2026-11-13-notifications-design.md`.

Each step starts with a failing test.

1. **Rules** (`packages/core/src/quiet-hours.ts`): `QuietHours { weekly, until, dangerRings }` with at most
   one window per ISO weekday; `quietStretches(hours, zone, from, to)` expands the week with
   `expandWeekly` and adds the one-off stretch up to `until`; `quietAt(hours, zone, at)` gives the stretch in
   force or null; `untilMorning(hours, zone, now)`; `ringsInQuiet(kind, reason)` for the danger list.
   Tests: a window across midnight belongs to its start day; a Friday window lasts into Saturday; a
   daylight saving night; the one-off on top of the week; until morning with a window in force, with one
   later today, with none (08:00); every danger condition rings and `print_finished` does not.
2. **Storage** (`packages/db`): table `quiet_hours` (`user_id` primary key, `weekly jsonb`, `until`,
   `danger_rings`, `updated_at`) with `describeTable`; the next free migration number on `origin/main`;
   `QuietHoursRepository` with `get(userId)`, `setWeek(userId, weekly, dangerRings, at)`,
   `setUntil(userId, until, at)`, `forUsers(ids)`. `pnpm docs:schema`.
3. **API** (`packages/api`): `GET` and `PUT /api/me/quiet-hours` (the week and the switch, signed in),
   `PUT /api/me/quiet-hours/until` (`{ until }`, `{ morning: true }` or `{ until: null }`), the same one-off
   for a linked private chat through `PUT /api/channel-links/{channel}/{address}/quiet-until`
   (`channels.link`), and `quiet` on every link of `GET /api/channel-links`: the stretches of the next 48
   hours and the switch, empty for a group chat. A `QuietHoursService.quietAt(userId, at)` for the turn
   of the visit call (notifications plan Phase 3). `pnpm api:generate`.
4. **Telegram** (`packages/ext-telegram`): a Bot API transformer that sends a message to a private chat
   silently while its link is quiet, unless the sender already chose; the notifier rings for a danger
   warning when the person's switch is on; answers to the person's own commands and presses keep their
   sound; the record stores whether a message rang. `/quiet` shows the state with "1 hour",
   "3 hours", "Until morning" and "Turn the sound back on".
5. **Web** (`packages/web`): a Quiet hours section on the Notifications tab of the account page: the state
   now, "Do not disturb" with its choices, the week of windows with "Same as Monday", and the switch.
   `pnpm i18n:extract`, Ukrainian messages. The style guide's Review section at 1728, 1440, 390 and 375.
6. **User docs**: the account notifications page in English and Ukrainian, the bot commands, a new shot.
