# The notification settings page (P13): plan

**Goal:** one page, "Notification settings", where a person sets what reaches their chats and an
administrator sets the farm's defaults, its group chats and the farm-wide timings (release spec 5.1,
5.2). P12 built the routing and its settings; this piece shows them.

**Base:** P12 (#17). No API change: the page reads `GET /api/settings`, writes `PUT /api/settings/mine`
and `/farm`, reads the group chats from `GET /api/channel-links` and writes a group's
`PUT /api/channel-links/{channel}/{address}/settings`. The shelves, channels and kinds come from
`@plastic-barrel/core` (`CHAT_SHELVES`, `CHAT_CHANNELS`, `CHAT_KINDS`, `shelfSettingKey`,
`parseKindOverrides`), the same lists `GET /api/notification-routing` serves.

## Decisions from the owner's review (01.12)

1. A cell is three buttons on a computer (one tap) and a list on a phone, where each shelf becomes a
   card with one field per channel.
2. "Single kinds" shows all 17 kinds grouped by shelf; each cell adds "As the shelf".
3. "Groups" stacks every group chat on one section, each with its own one-column table, its kinds fold
   and its day thread settings.

## Sections

- **Mine > My channels**: the Telegram and Google Chat panels that sat on the account page.
- **Mine > What and when**: the shelf table over the person's chats, the kinds fold, "Wake me when a
  print stops at night", the personal timings that were on the account page, and the quiet hours. Room
  for P14's modes and reports, nothing built.
- **Farm > Groups** (`settings.manage`): every linked group chat.
- **Farm > Defaults for people** (`settings.manage`): the farm's shelf table and kinds fold.
- **Farm > General** (`settings.manage`): offline after, the grouping window, sent messages, the
  delivery log, the shift end question, the visit call timings and the free printer notice, moved from
  Farm settings > General unchanged.

The table's columns are the channels whose bot is running; with none, the table says so and links to
Farm settings > External services.

## Tasks (test first each)

1. `features/notification-settings/routing.ts`: reading and changing a `notifyKinds` text by kind and
   channel. Unit tests.
2. `DeliveryCell` and `RoutingTable`: buttons on a computer, a list on a phone, the source line
   ("from the farm", "changed") and a way back to the farm's value.
3. The page, its route `/notification-settings?section=…` and the section list with group headings
   (`SectionList` learns optional groups).
4. Each section; the account page loses its Notifications tab (an old link with `tab=notifications`
   lands on the new page), Farm settings > General loses the moved fields and links to the page, the
   group list under External services links to the page, the notification centre gets a gear and the
   account menu an entry.
5. Messages in both languages; `docs/user/*/daily-work/notification-settings.md`; screenshots.
