# The built-in roles and the roles matrix

Backlog 12.4m and 12.4p of the farm manager design. 12.4p, built-in roles that the owner can edit,
delete and restore, was built in spec 6.2 and 6.2b and stays as it is. This design covers 12.4m:
which built-in roles a new farm gets, what each may do by default, and how the "Roles and permissions"
table stays readable with 54 permissions and six roles. The owner decided each point in a grilling on
5 and 6 December 2026.

## Why

On a farm of about 50 printers, someone runs production without running the server: they take
orders, keep the catalog, fill the queues, set print blocks and plan who comes when. Before this design
all of that was the admin's alone, so such a person had to be an admin and could also take roles away
from others or restore an archive over the live farm.

## The roles

Six built-in roles, from the strongest to the weakest: Admin, Manager, Operator, Dispatcher, Viewer,
Kiosk. The matrix and the user form list them in this order, then the farm's own roles by machine name.

**Manager** (`manager`, «Менеджер»), new. Everything an operator may do, plus running production and
setting up printers:

- production: `orders.manage`, `queues.manage`, `catalog.manage`, `filaments.density`, `blocks.manage`,
  `prints.override`, `clearing.hold`;
- people: `presence.manage`, `presence.report`, `notifications.manage`;
- printers and places: `printers.manage`, `printers.macros`, `printers.klipper_config`,
  `printers.archive`, `locations.manage`, `power.manage`.

A manager does not get: `users.manage`, `roles.manage`, `lights.manage` (the three restricted ones),
`settings.manage`, `farm.backup`, `farm.restore`, `printers.delete`, `kiosks.manage`, `system.view`,
`logs.manage`, `channels.link` and `channels.credentials` (chat bots use them, not people),
`scheduler.decide` (an outside scheduler) and `prints.dispatch`.

**No technician role** (owner). Setting up printers goes to the manager. A farm that wants a person for
the hardware alone makes its own role.

**Night alarms stay with the dispatcher** (owner). `prints.dispatch` wakes a person at any hour; a
manager who is on call at night gets both roles.

**Dispatcher** catches up with the operator (owner): it gets `queues.rows` and `printers.measure`,
which reached the operator after the dispatcher was made as its copy. A dispatcher is now an operator
who also hears of failures at any hour.

**Operator and dispatcher** get `presence.report` (owner): the person on site is the first to see that
a colleague went home, and the scheduler calls whoever is really there. Changing someone's weekly
schedule stays with `presence.manage`.

Viewer and kiosk do not change.

### Existing farms

No migration. The delivery of built-in roles (spec 6.2b) runs on the next start: it creates `manager`
unless a role of that name exists, which it then leaves alone, and adds the new default permissions to
`operator` and `dispatcher` if those roles still exist. A permission the owner removed earlier stays
removed only if it was delivered before; these three were never delivered to those roles, so they
arrive. Nobody is given the new role.

## The matrix

The owner chose variant B of the mockup:

- The permissions stand in six groups, each under a heading with a short line of what it holds:
  Printers; Files and prints; Production; People and notifications; Lights, power and places; Farm
  and access. A permission the web app does not know, from an extension or a newer server, goes to a
  last group, "Other".
- The row of role names and the heading of the group being read stay at the top while the page
  scrolls, so every column keeps its name.
- `queues.rows` gets its label and hint ("Add rows to queues"); before this it stood at the end of
  the table as a bare name.

The admin column keeps one cell, "Holds every permission", now one per group.

## Left to the builder

The exact group of each permission and the order inside a group; the wording of headings and hints;
how the sticky header is built, as long as it works in the page's scroll and on a phone, where the
table scrolls sideways.
