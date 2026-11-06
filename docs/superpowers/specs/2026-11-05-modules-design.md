# Modules: design

Status: designed with the owner from 2026-11-04 to 2026-11-06. Nothing here is built yet. The module system is
built after M2b and M3, possibly as a milestone of its own; until then M2b and M3 follow their own plans
unchanged. The architecture decision is drafted as ADR 0018 (`docs/adr/0018-modules.md`).

Optional features grow one switch at a time. Stock has `stockFeature` and print blocks have
`printBlocksFeature`, both under Farm settings > General > Features. A switch hides screens and skips some logic,
but the code still loads, the routes still answer and the tables stay whatever the farm does. Core types
also know every optional feature by name: `PrinterView` carries `bedLevel` and `spool`, and
`NotificationKind` is a closed union that lists the print block kinds.

The owner wants four things:

1. Split the code into independent functional domains. Modules may depend on each other.
2. Really switch off code that is not in use, so that it is not loaded at all.
3. Grow the hook system and find where hooks are needed.
4. An API for writing modules and plugging them in, good enough for people outside the project.

The model is Drupal's module system. Section 14 says what this design takes from Drupal and what it leaves.

Values the owner did not rule on are marked **[default]** and listed in section 16.

## 1. The owner's decisions

1. A module lives in this repository for now. The module API must work, from its first version, for a module
   that is a separate npm package dropped into a `modules/` folder next to the compose file, so our own
   modules are written as if they were foreign. A module runs inside the server process with full trust and
   no sandbox. Code that is not trusted runs as an extension, out of process, over the public API.
   Installing modules from the web app, from a catalog, is not planned.
2. Modules and extensions stay two notions. A module runs inside the server: routes, tables, hooks, settings,
   web pieces. An extension is a separate process that uses the public API with a token, like the Telegram
   bot. The server side of messengers becomes a module; the Telegram bot stays an extension that needs it.
3. The routes of a module that is not installed are never registered. They answer 404 like any unknown path.
4. A module is either installed or not installed. There is no "disabled" state. Uninstalling a module deletes
   all of its data. The module's own hooks create its structures on install, remove them on uninstall and
   run its own migrations.
5. When a module recorded as installed cannot be loaded (its package is missing, its version does not fit,
   its code throws while loading), the server does not start. It prints one message that names the module,
   says what is wrong and gives two ways out: put the right package back, or run `modules forget`.
6. The set of modules is a comma-separated list in the environment variable `PB_MODULES`. Changing the set
   means editing the variable and restarting the server. The web app does not install or uninstall modules.
7. The list only installs. A module that is installed but missing from the list stops the start. Uninstalling
   is a separate command that shows what will be deleted and asks for confirmation. A name in the list that
   matches no module stops the start, with the closest known name as a hint.
8. A listed module whose required module is not listed stops the start. Nothing is installed without being
   listed. Uninstalling a module that another installed module requires is refused.
9. The candidates for modules are stock, print blocks, messenger channels, camera light, bed level check,
   Spoolman, the farm walk-through, kiosk mode, power sources, the clearing hold, the parts catalog with
   orders, and the scheduler. Without the scheduler the farm is manual control of many printers. The
   concrete list is decided after M2b and M3 are built, so that their plans are not rewritten now.
10. A module owns only its own tables, and uninstalling drops them whole. Data a module keeps about another
    module's or the core's entity lives in the module's own table, keyed to that entity.
11. Shared views (the printer view first) have two hooks. First every module fills its own slot, all in
    parallel. Then an alter hook runs the modules one after another, and each may change anything in the
    view. The alter hook is a deliberate way to cut corners cheaply; its price is paid with the guardrails of
    section 6.3.
12. Entities that modules care about have storage hooks, as Drupal has `hook_entity_presave` and its
    siblings: inside the transaction before and after the write, and events after the commit.
13. A module declares its own hooks, as the core does. A module may depend on another one optionally; it
    then gets that module's hooks when it is installed and works without them when it is not.
14. The scheduler's decision function stays pure. Modules shape its decisions only through the data it is
    given.
15. A module id has a vendor scope: `plastic-barrel/print-blocks` for ours, `<vendor>/<name>` for others.
16. Fields of the manifest can be a value or a function of the module environment. The environment is an
    interface, so it can grow; its first method is `hasModule(id)`.
17. The web app knows a module's menu items and pages from the server before it loads any of the module's
    code, and loads that code only when a page or a slot needs it. Web pieces of third-party modules come
    later, but the contract is the same from the start.
18. When `PB_MODULES` is not set, the default set of modules is installed. An upgrade that turns part of the
    core into a module keeps the farm running without any change to its environment.
19. A module reads the core's tables directly. Their types are part of the versioned module API, so a core
    migration that renames or drops a table or a column is a breaking change for modules.
20. The view built by contributions and alters goes to clients only. The core decides with its own view, so a
    module changes whether a print starts only through a guard or the scheduler's input.

## 2. Terms

- **Core.** Everything that runs whatever modules are installed: printers and adapters, places and
  locations, people, roles and permissions, settings, files, the notification centre, the event stream and
  the bridge, printer health, printer models. Until the conversions of section 12 the core also holds
  everything that is a module candidate today.
- **Module.** A package that the server loads at start because `PB_MODULES` lists it. It brings tables,
  routes, hooks, settings, permissions, notification kinds and web pieces.
- **Extension.** A separate process that talks to the public REST API and the event stream with a token. It
  can be written in any language. The core does not start it.
- **Module set.** The modules listed in `PB_MODULES`, or the default set when the variable is not set. It
  changes only with a restart.
- **Module registry.** A core table with one row per installed module: id, version, when it was installed,
  and a snapshot of what it declared at the last start (section 4.6).

## 3. Lifecycle

### 3.1 Two states

A module is installed or it is not. Drupal had a third state, "disabled", until version 8 removed it: the
data of a disabled module went stale because its updates did not run, other data kept pointing at it, and
uninstalling it later needed code that was not loaded. This design has no third state. A farm that does not
want stock uninstalls the stock module and loses the stock data. A module that wants to be switched off
without losing data offers its own setting for that, and its code stays loaded.

### 3.2 `PB_MODULES`

`PB_MODULES` is a comma-separated list of module ids, for example
`PB_MODULES=plastic-barrel/production,plastic-barrel/stock,plastic-barrel/print-blocks`. Spaces around the
commas are ignored.

- Not set: the default set, every first-party module that used to be part of the core (section 13).
- Set, even to an empty string: exactly the listed modules.

This is a deliberate exception to ADR 0011, which keeps environment variables for infrastructure and
first-start values. Which code runs is a deployment decision, made next to the image tag, and the owner wants
it there.

### 3.3 The start

The start runs these steps in order and stops at the first failure with one message that a person can act
on:

1. Read `PB_MODULES` and find each module's package: first-party modules in the image, third-party modules
   in the modules folder (`PB_MODULES_DIR`, **[default]** `/app/modules` in the image, mounted from
   `./modules` next to the compose file). Load each module's `./server` entry and read its manifest. No
   module code beyond the manifest runs yet.
2. Check the set:
   - every id is known; an unknown one stops the start and names the closest known id;
   - every module's `apiVersion` range accepts the module API of this core;
   - every `requires` entry is in the set with a version in its range; every `optional` entry that is in the
     set has a version in its range;
   - the dependency graph, counting optional dependencies that are present, has no cycle.
3. Take the migration lock (spec 9.3, the migration lock plan).
4. Compare with the registry. A module that is installed but not in the set stops the start with: "Module
   `plastic-barrel/stock` is installed but not in `PB_MODULES`. Add it back, or uninstall it with
   `modules uninstall plastic-barrel/stock`." A module in the registry whose package was not found has
   already stopped the start in step 2; that message also mentions `modules forget`.
5. Run the core migrations.
6. For each module in dependency order:
   - not installed yet: create its PostgreSQL schema, run its migrations, call `install(ctx)` and add the
     registry row, all in one transaction;
   - installed: run its pending migrations;
   - adopted (section 13): record it as installed without calling `install`, then run its migrations, the
     first of which moves its existing tables into its schema.
7. Write the snapshot of each module's declarations into the registry (section 4.6).
8. Release the migration lock.
9. Call `start(ctx)` of each module in dependency order. A module's `start` returns the API it offers to the
   modules that depend on it. Routes, hook taps, settings, permissions, notification kinds and background
   tasks are registered here.
10. Build the OpenAPI document and the response schemas, now extended by the modules (section 6.3), and
    start listening.

A module whose `start` throws stops the start like a missing package does, with the same two ways out.

### 3.4 Uninstalling

Uninstalling is a command, run while the server is stopped:

```bash
docker compose run --rm server modules uninstall plastic-barrel/print-blocks
```

In development it is `pnpm modules uninstall <id>`.

1. The command refuses while a server holds the single-instance lock (ADR 0007), because the running server
   has the module's code loaded.
2. It refuses while another installed module requires this one, and lists those modules.
3. It loads the module and asks its uninstall checks for reasons to refuse **[default]**. A check returns
   reasons in the module's words, for example "3 print blocks are still in force; lift them first".
4. It shows what will be deleted: each table of the module's schema with its row count, the stored values of
   the module's settings, the roles that hold the module's permissions, the notifications of the module's
   kinds.
5. The person types the module id to confirm.
6. In one transaction: `uninstall(ctx)` of the module, then the core deletes the notifications of the
   module's kinds, the stored values of its settings and the module's permissions from every role, drops the
   module's schema and deletes the registry row.
7. The person then removes the module from `PB_MODULES` and starts the server.

### 3.5 Forgetting

`modules forget <id>` is the way out when the module's code is gone and cannot come back. It needs no module
code. It deletes the registry row, then deletes the notifications, setting values and role permissions that
the snapshot lists. It does not drop the module's schema: it prints the schema's name and the SQL that would
drop it, and leaves that to the person. Both commands write what they did to the server log of the next
start as well.

## 4. A module

### 4.1 The package

One module is one package. First-party modules are named `@plastic-barrel/module-<name>`, for example
`@plastic-barrel/module-print-blocks`, and live in `packages/`. A third-party module is any npm package of
the same shape. A package exports:

- `./server` (required): the manifest, as the default export;
- `./web` (optional): the web pieces (section 8).

The module's version is the `version` of its `package.json`. The manifest does not repeat it, so the
version cannot be written in two places that drift apart.

### 4.2 The id

A module id is `<vendor>/<name>`, lower case, with hyphens inside each part. The vendor `plastic-barrel` is
reserved for this project. A third-party example is `whisker-works/cat-shelf`, a module that counts the
printed cat toys waiting on a shelf. Every name derived from the id is qualified the same way for every
module, ours included:

| What | Form | Example |
|---|---|---|
| PostgreSQL schema | `<vendor>__<name>`, hyphens to underscores | `plastic_barrel__print_blocks` |
| Routes | `/api/<vendor>/<name>/...` | `/api/plastic-barrel/print-blocks/blocks` |
| Permissions, settings, notification kinds, event types | `<vendor>/<name>:<local>` | `plastic-barrel/print-blocks:manage` |

People see labels, never these strings, so their length costs nothing. The public API is before its 1.0, so
the routes of print blocks may move when print blocks become a module.

### 4.3 The manifest

```ts
import { defineModule } from '@plastic-barrel/module-api';

export default defineModule({
  id: 'plastic-barrel/print-blocks',
  label: { en: 'Print blocks', uk: 'Блоки друку' },
  description: { en: 'Windows when no new print starts.', uk: 'Вікна, коли нові друки не стартують.' },
  apiVersion: '^1.0',
  requires: {},
  optional: { 'plastic-barrel/power': '^1.0' },
  lifecycle: 'stable',
  permissions: [{ name: 'manage', label: {...}, hint: {...}, grantTo: ['admin'] }],
  settings: { marginPct: {...}, marginMin: {...} },
  notificationKinds: ['set', 'changed', 'lifted'],
  menu: [{ path: 'blocks', label: {...}, permission: 'manage', group: 'scheduler' }],
  migrations: { '0001-adopt-print-blocks': m0001 },
  uninstallChecks: [openBlocks],
  install(ctx) {},
  uninstall(ctx) {},
  start(ctx) {
    // routes, taps, background tasks; returns the API for dependent modules
  },
});
```

- `apiVersion` is a semver range of the module API (`@plastic-barrel/module-api`). Section 10 says what that
  version covers.
- `lifecycle` is `experimental`, `stable` or `deprecated`, as in Drupal. The web app marks experimental and
  deprecated modules on the modules page.
- Local names (`manage`, `marginPct`, `set`) are qualified by the core with the module id.
- `install`, `uninstall` and `migrations` are the module's own; the core only calls them at the right time.

### 4.4 Values or functions

Any declaring field (`permissions`, `settings`, `notificationKinds`, `menu`, the route table, the slots) may
be a value or a function that receives a `ModuleEnvironment`:

```ts
interface ModuleEnvironment {
  /** Whether a module is in this start's module set. */
  hasModule(id: string): boolean;
}

permissions: (env) => [
  { name: 'manage', ... },
  ...(env.hasModule('plastic-barrel/camera-light') ? [{ name: 'light.toggle', ... }] : []),
],
```

The core calls each function once, at start, after the set is checked. The environment holds only facts
about the module set, which change only with a restart, so what a module declares is stable while the
process runs. A function never reads settings or the database: a permission that appeared and vanished at
run time would leave roles pointing at nothing. The interface may grow, for example with the version of a
module, under the same rule.

### 4.5 What `ctx` gives a module

`ctx` is the whole contact surface between a module and the core:

- `hooks`: the core hooks and the hooks of the modules this one requires or optionally depends on; an
  optional one that is not installed is `undefined`;
- `db`: a Kysely instance with full access, bound to the module's schema by default, and the transaction
  helper the core repositories use. A module reads core tables directly, typed by the core's table types that
  `@plastic-barrel/module-api` exports; it writes only to its own (5.2);
- `routes`: the route registrar (section 7.1);
- `settings`, `permissions`, `notifications`: registration and reading;
- `clock`: the `Clock` (domain code never reads the system time);
- `log`: a logger that names the module;
- `files`: the file storage layer (ADR 0014), with the module as the consumer;
- `tasks`: a way to run background work that stops with the server.

A module imports nothing from `@plastic-barrel/core`, `api` or `db` except through
`@plastic-barrel/module-api`. A Biome plugin enforces it, as it already enforces the `Clock` rule, so our
modules stay as foreign as a third party's.

### 4.6 The snapshot

At every start the core writes into the module's registry row what the module declared: its qualified
permissions, setting keys, notification kinds and the name of its schema. Uninstall and forget use the
snapshot, so they work the same whether the module's code is there or not.

## 5. Data

### 5.1 One schema per module

Every module gets its own PostgreSQL schema, created on install and dropped on uninstall with
`drop schema ... cascade`. Its tables need no name prefix and cannot collide with another vendor's. Kysely
reaches them with `withSchema`; `ctx.db` sets it for the module. The module's migration table lives in its
schema as well, so the history of its migrations goes with it. `pnpm docs:schema` learns to read every
schema and to group tables by module; every table and column still gets its description through
`describeTable`.

### 5.2 Rules for references

1. A module writes only to its own tables. Data it keeps about something else lives in its own table, keyed
   to that thing. Example: "the bed level check is on for printer Luna" is a row in the bed level module's
   table, not a column of `printers`.
2. The core never references a module's table, and a module never references the tables of a module it does
   not require.
3. A module's foreign keys to the core, and to modules it requires, use `on delete cascade` or
   `on delete set null`. A module that wants to refuse a deletion does it with a `predelete` guard
   (section 6.4), which has its code loaded, because the module is installed.
4. A table shared today between a future module and the core is split when the module is created. Stock is
   the known case: `stock_lots` holds both the parts a batch keeps (orders) and free stock (the stock
   module). When stock becomes a module, free lots move to a table of the stock module, and orders offer two
   extension points: a batch closed with extra parts, and a batch that still needs parts (section 12).

### 5.3 Migrations

A module's migrations are its own, named and written like the core's (`NNNN-kebab-name.ts`, `up` and
`down`), and run by a Kysely `Migrator` whose migration table sits in the module's schema. The core's
migrations run first, then the modules' in dependency order, all under the one migration lock. Old
migrations of a module are never deleted, because a farm may install the module years after the first
version. `install` runs after the module's migrations, so it can rely on the tables existing; it is for data
such as default rows.

### 5.4 Things modules leave in shared places

Some of a module's data sits in core tables because the core owns the feature: notifications of the
module's kinds, stored values of the module's settings, the module's permissions inside roles. The snapshot
lists them, and uninstall or forget deletes them. Since a module is either installed with its code or the
server refuses to start, the core never has to show a notification whose module is gone.

## 6. Hooks

ADR 0005 stands: the core exposes tapable hooks, events run in parallel, guards run in order and the first
veto wins, each guard has a timeout and a fail-open or fail-closed policy. This section adds the kinds the
modules need and the rules for ordering, errors and visibility.

### 6.1 Kinds

| Kind | tapable | When | What a tap may do |
|---|---|---|---|
| Event | `AsyncParallelHook` | after a commit | anything, including network; cannot change the outcome |
| Guard | `AsyncSeriesBailHook` | before an action | return a refusal with a reason |
| View contribution | `AsyncParallelHook` | while a shared view is built | fill its own slot |
| View alter | `AsyncSeriesWaterfallHook` | after all contributions | change anything in the view |
| Entity presave | `AsyncSeriesWaterfallHook` | inside the transaction, before the write | change field values of the entity |
| Entity insert, update, delete | `AsyncSeriesHook` | inside the transaction, after the write | write to its own tables |
| Entity predelete | `AsyncSeriesBailHook` | inside the transaction, before a delete | refuse with a reason |
| Scheduler input contribution | `AsyncParallelHook` | while the scheduler's input is gathered | add constraints in the scheduler's types |
| Scheduler input alter | `AsyncSeriesWaterfallHook` | after the contributions | change the input |
| Schema alter | `SyncWaterfallHook` | at start, before routes are built | add fields to response schemas of shared views |
| Lifecycle | manifest functions | install, uninstall, migrations, start | see section 3 |

### 6.2 Order

Hooks that run one tap after another (alter, presave, entity hooks, guards) run the taps in dependency order:
a module's tap runs after the taps of the modules it requires or optionally depends on. Modules with no
dependency between them run in the order of their ids, so the order is the same on every start. A module may
move its tap with tapable's `stage` for a special case. There are no global weights. Hooks that run in
parallel have no order.

### 6.3 Shared views: contribute, then alter

The printer view goes to every client on every change, temperatures included, several times a second on a
farm of 50 printers.

The two phases build the view that clients get, in the API layer, where the view goes out through REST and
the event stream: once per change, cached, and shared by all clients, with only the slot filtering done per
client. The core decides with its own view. `FarmRuntime`, the `beforeStart` guards, the dispatcher and the
`printerUpdated` taps see the core's view without slots or alterations, so an alter tap can never change
whether a print starts. A module that wants a say in that uses a guard (6.1) or the scheduler's input (6.6),
which have timeouts and failure policies. A module that needs the client view in its own code asks the core
for it.

The client view is built in two phases:

1. Contribute: All modules that tapped the view's contribution hook run at once. Each returns a value for
   its own slot, `view.modules['<vendor>/<name>']`. A module that needs time should keep its value ready (in
   memory, refreshed in the background) and return it at once; one that cannot afford the memory may wait on
   input and output, which is why this phase runs in parallel. A module whose value changes outside a printer
   update (a new bed measurement) asks the core to publish the printer again.
2. Alter: The view, with every slot filled, passes through the alter taps in order (6.2). An alter tap may
   change anything: its own slot, another module's slot, a field of the core.

Guardrails:

- Schemas: Fastify serialises responses through their schemas and drops unknown properties without a
  word. A module therefore declares, at start, the schema of its slot and any field it adds to the view,
  through the schema alter hook. The OpenAPI document of a running server describes the core with the
  installed modules. `packages/sdk/openapi.json` in the repository describes the core with all first-party
  modules; a third-party module generates the types for its own slot from its own schema.
- Views only: Alter changes what goes to the client. It never writes to another module's or the core's
  tables; that stays with entity hooks and the rules of section 5.2.
- Visibility: A module declares which permission a client needs to see its slot. The bridge removes the
  slot for everyone else, as it already filters event stream messages by permission. An alter tap that copies
  restricted data into a public field is the module's fault, under full trust.
- Failures: A contribution that throws or times out (the listener timeout of `callSafely`, 5 seconds)
  leaves its slot out of this view. An alter tap that throws or times out leaves the view as it was before
  that tap. Both are logged with the module id.
- Tracing: In development the core records which module changed which field of a view during alter, and a
  debug route shows it for one printer. "Why does Luna say printing when it stands still?" has an answer.

Shared views are few: the printer view first, the order view when orders have one, perhaps the text of a
notification. A module's details (a bed's measurement history, the list of print blocks) go through the
module's own routes, not through the view.

### 6.4 Entity storage hooks

Drupal can offer `hook_entity_presave` because every entity goes through one storage. Here each repository
writes with its own Kysely queries, some of them bulk updates inside a transaction. So:

- An entity that has storage hooks is written only through its repository. A Biome plugin rejects
  `insertInto`, `updateTable` and `deleteFrom` on its table anywhere else.
- Inside the transaction: `presave` (may change field values of the entity, never add columns), then the
  write, then `insert`, `update` or `delete`. Before a delete, `predelete` may refuse. Taps get the
  transaction and do database work only: no network, no notifications. A tap that throws rolls the whole
  write back, so a broken module stops the save of a printer instead of leaving half of it. A tap gets 5
  seconds **[default]**; after that the transaction is rolled back with the module named in the error.
- After the commit: an event, like `printerUpdated` today, for network, notifications and anything slow.
- There is no `load` hook. Changing entities as they load would sit on the hottest path and fight caches;
  showing a module's data is what view contributions are for.
- Hooks are added for the entities modules need, when they need them: printer, place, location and user
  first; order, batch, part, plate and print run when the modules that need them appear.

A module's own rows about a deleted entity go by `on delete cascade`; no hook is needed for that.

### 6.5 Module hooks and optional dependencies

A module declares its own hooks on the API that `start` returns, with the same kinds and the same rules as
the core's. Examples: print blocks offer a guard `measurementAllowed(printer, at)`; stock offers an event
`stockChanged`. Another module reaches them through `ctx.hooks` only if it lists the module in `requires` or
`optional`. Tapping a hook of a module it does not list is a start error, so the dependency graph is
complete and the order of 6.2 can be derived from it.

`optional` is for integration. The bed level module lists print blocks as optional: when they are
installed, an automatic measurement asks `measurementAllowed`; when they are not, it measures whenever the
printer is free. It is the explicit version of Drupal's `config/optional`.

### 6.6 The scheduler

`decide()` in `packages/core/src/scheduler/decide.ts` is a pure, synchronous function of its input. The
scheduler simulator and the tests run it without a database, and they must keep doing so. Modules therefore
never run inside it. They act while its input is gathered:

- The contribution hook collects constraints from the modules in parallel. The constraints are generic types
  of the scheduler that know nothing about modules: windows without new starts (where, when, the policy:
  allowed overrun, pre-heat before the end, measurements allowed), budgets of a resource (a power source with
  a capacity, a printer's cost while it heats), holds on people, and ranking weights for candidates (the
  waterfall ranking of ADR 0005 becomes input data).
- The alter hook may change the gathered input.
- `decide()` then runs on plain data.

A module whose rule does not fit the generic types needs those types extended. That is a deliberate change of
the module API, reviewed as one, not a hook added in the middle of the loop.

### 6.7 Hooks to add and to move

Existing hooks keep their names and kinds. When the feature that raises one becomes a module, the hook moves
to that module's API:

| Hook | Kind | Moves to |
|---|---|---|
| `printerUpdated`, `printerRemoved`, `notification`, `notificationClosed`, `presenceChanged`, `onMyWayChanged` | event | stays in the core |
| `beforeStart` | guard | stays; M2b's start calls it |
| `holdChanged` | event | the clearing hold module |
| `blockChanged` | event | print blocks |
| `powerChanged`, `powerFreed` | event | power sources |
| `spoolReplaced` | event | Spoolman |
| `lightChanged` | event | camera light |
| `stockChanged` (M2a) | event | stock |

New core hooks:

| Hook | Kind |
|---|---|
| `views.printer.contribute`, `views.printer.alter` | view |
| `schemas.alter` | schema alter |
| `entities.<entity>.presave`, `.insert`, `.update`, `.delete`, `.predelete` for printer, place, location, user | entity |
| `scheduler.input.contribute`, `scheduler.input.alter` | scheduler input |

Names state a capability, never a consumer (ADR 0005, spec 5.1.6).

## 7. Server pieces

### 7.1 Routes

A module adds routes through `ctx.routes`, declared like the core's: method, path, permission, request and
response schemas, handler. The registrar puts the module's prefix in front of the path and refuses a route
without a permission, as `auth/plugin.ts` does for the core. A route table may be a function of the
environment (4.4).

### 7.2 Permissions

A module declares its permissions in the manifest with labels and hints, through the permission registry
that already has `declare` for this purpose. `grantTo` names the built-in roles that get the permission when
the module is installed **[default]**; built-in role delivery (`core/src/builtin-delivery.ts`) applies it.
On uninstall the permission leaves every role.

### 7.3 Settings

A module declares its settings with type, default, description and a scale from ADR 0013 (`equipment`,
`catalog`, `person`, `order`, `light`). Keys are qualified with the module id. A module cannot add a new
level or scale; that is a change to the core **[default]**. A module's settings appear on the settings page
under a section of the module, built from the definitions, as a list on the left like the other sections
(spec 2.1.8).

### 7.4 Notifications and the event stream

A module declares its notification kinds, each with a title and a body template in English and Ukrainian
(ICU messages, so plurals work). `NotificationKind` stops being a closed union; the kinds of the core and
their texts in the web app and the bots stay as they are. When a module raises a notification, the core
renders its title and body in both languages and stores them on the notification **[default]**. The web app
and the bots show these texts for every kind they do not know, so the Telegram bot, an extension that cannot
load module code, needs no change for a new module. A module may also send its own event stream messages; their types are qualified, and each
type names the permission that may see it. The bridge filters them like core messages.

### 7.5 Background work

`ctx.tasks` runs a module's timers and loops and stops them with the server. A module never starts a timer
or a child process outside it.

## 8. The web app

1. A module declares its menu items, page paths, settings section
   and the permissions they need in the server manifest. At start the web app reads `GET /api/modules`
   (installed modules with their labels, lifecycle, menu items, pages and slots) and builds the menu from it.
2. First-party modules are built with the web app, each into its own chunk loaded with
   `import()`. The chunk of a module that is not installed is never requested, because the web app does not
   know the module exists. A module's chunk loads when one of its pages opens or one of its slots renders.
3. Core pages offer named places for module pieces, named by capability: a panel on the printer
   page, a badge on the printer card, a section of the farm settings, a column of the orders table. Example:
   the bed level module puts its "Bed level" panel on Luna's page, and the panel's code loads when the page
   opens.
4. A module brings its own Lingui catalogs in English and Ukrainian. `pnpm i18n:check`
   checks them like the core's.
5. A module's web code imports only `@plastic-barrel/web-modules` (slots, query helpers,
   components, translations) and the shared libraries: React, TanStack Router and Query, React Aria
   Components, Lingui. A lint rule holds this from the first module.
6. Web pieces of third-party modules come later, with the first third-party module that has screens. The contract
   stays as above. What has to be built then:
   - The server serves the module's prebuilt ESM bundle from the modules folder, on the same origin, so the
     content security policy `script-src 'self'` still holds.
   - The shared libraries are served as separate ESM files and mapped with an import map, so the module uses
     the web app's React instead of its own. They can no longer be tree-shaken for the web app alone; the web
     bundle size plan must count that. The majors of React and the other shared libraries become part of
     `apiVersion`.
   - Tailwind generates only the classes it finds in our sources at build time. A third-party module builds
     its screens from the components of `@plastic-barrel/web-modules` or ships its own CSS on our design
     tokens (CSS variables). ADR 0010 applies to its screens like to ours.

## 9. Modules and extensions

The Telegram bot shows the split. The bot is an extension: a process with a token that uses the public API
and the event stream. The server side it relies on (the tables `channel_link_codes`, `channel_links` and
`channel_bots`, the routes under `/api/channel-links`, the Telegram panel in the account page) becomes the
module `plastic-barrel/channels`. When that module is not installed, its routes answer 404, the panel is not
in the web app, and the bot logs at start that the server has no channels module and exits instead of
running idle. An extension finds out which modules a server has from `GET /api/modules`.

The bridge from hooks to the event stream (ADR 0005, spec 5.3.1) stays in the core for now. It could become
a module later; nothing in this design depends on that.

## 10. Trust and versions

A module runs in the server process with full access to the database, the files and the network. There is
no sandbox, as in Drupal. The modules page of the web app says so next to every third-party module, and the
documentation says so where it explains `PB_MODULES_DIR`. Untrusted code belongs in an extension.

`@plastic-barrel/module-api` carries the module API version, a semver of its own. It covers `ctx`, the hook
names and their payload types, the scheduler's constraint types, the slots, `ModuleEnvironment`, the types of
the core's tables, and later the majors of the shared web libraries. A core migration that renames or drops a
table or a column is a breaking change of the module API and raises its major; adding one is not.
`pnpm docs:schema --check` already sees every schema change, and it warns when a change removes or renames
something in the core. Every breaking change goes into the changelog. Hook payloads were already a public contract under ADR 0005; this puts a version number on them.

## 11. Testing

- `@plastic-barrel/module-api` ships a helper that starts the core with a given module set
  on the test database, so a module's tests run with exactly the modules it needs **[default]**.
- `pnpm check` runs a start matrix **[default]**:
  - the core with no modules;
  - the default set;
  - each first-party module with only its `requires`.
  Each starts, migrates and serves `GET /api/modules`. This catches a module that quietly relies on another
  one it does not list.
- For each first-party module: dump the database schema, install, uninstall,
  dump again; the two dumps must be equal **[default]**.
- The scheduler keeps its pure tests and simulator. Module constraints reach them as data.
- The import rules of section 4.5 and of section 8, item 5, and the repository-only writes of 6.4 are Biome plugins, so a
  violation fails `pnpm lint`.

## 12. Candidates

The owner decides the list after M2b and M3 are built. What each candidate is expected to need, from the code
as of M2a:

| Candidate | Owns today | Needs from the core or other modules |
|---|---|---|
| `production` (parts catalog, orders, batches) | catalog and order tables (M2a) | entity hooks for order, batch and part; the batch extension points below |
| `stock` | free stock, manual lots, kits, the stock screens | requires `production`; free lots in its own table; orders offer "a batch closed with extra parts" (in the transaction; without stock the extras leave as `untracked`, as with `stockFeature` off today) and "a batch still needs parts" (a waterfall in the transaction; stock offers free lots) |
| `print-blocks` | `print_blocks`, block screens, `blocks.manage`, three notification kinds, `blockChanged` | no-start windows as scheduler input; `predelete` guards on printer, place and location (today `printer_has_blocks`, `place_has_blocks`); offers `measurementAllowed`; the next visit takes blocks as input |
| `power` | power sources, printer power cost | resource budgets as scheduler input; `prints.override` for the budget at a manual start (M2b) becomes the module's |
| `clearing-hold` | the clearing hold and its notifications | a hold on people as scheduler input; next visit input |
| `scheduler` | presence, schedules, planned visits (ADR 0017), `decide` | the dispatcher of M2b stays in the core; without the scheduler the farm starts prints by hand |
| `camera-light` | lights tables (`0041`), leases, the WLED adapter use | printer view slot; the Moonraker adapter's light driver stays in the adapter |
| `bed-level` | `bed_measurements` and its settings | printer view slot (replaces `PrinterView.bedLevel`); a large part of `FarmRuntime` moves out; optional on `print-blocks` |
| `spoolman` | external services, the Spoolman client | printer view slot (replaces the Spoolman half of `PrinterView.spool`; the spool entered by hand stays in the core) |
| `channels` | channel links and bots | see section 9 |
| `walkthrough`, `kiosk` | not built yet | if built before the module milestone, built in their own folders so that moving them is cheap |

## 13. Getting there

The module system is built after M2b and M3, possibly as its own milestone. M2b and M3 do not change for it.
Its plan is written once M3 is merged, against the code of that day **[default]**. The host needs two locks
that do not exist yet: the migration lock (plan `2026-11-03-migration-lock.md`) and the single-instance lock
of ADR 0007. The host's plan builds them unless their own plans landed first.

1. The module host: `@plastic-barrel/module-api` and `@plastic-barrel/web-modules`, the registry table,
   `PB_MODULES`, the start sequence, the `modules` command, the hook kinds of section 6, `GET /api/modules`,
   slots in the web app, the test host and the lint rules. No feature moves yet. The module API exports only
   generic types: the scheduler's constraint types of 6.6 are added to its input next to today's
   feature fields (`blocks`, `powerSources`, `powerHolds`, `blockMargin`), which stay internal and are not
   exported, and the same holds for `PrinterView.bedLevel`, `spool` and `power` and the `hold` and `bed`
   fields of notifications, and the exported table types leave out the tables of the candidates of section 12
**[default]**. Each conversion moves its feature onto the generic types and
   deletes the old field, so module API 1.0 never names a feature that may become a module.
2. A pilot: one small candidate moves first and proves the host end to end, with a web piece. The owner
   picks it with the list.
3. Conversions, one module per release, in the order the owner sets.

Each conversion of a part of the core into a module ships an adoption:

- The module joins the default set, so a farm without `PB_MODULES` keeps it.
- A farm that sets `PB_MODULES` and does not list the module has its data anyway. The start treats that data
  as an installed module and stops with the message of 3.3 step 4: list the module, or uninstall it with the
  command **[default]**.
- On a fresh database the old core migrations that created or changed the module's tables must not create
  them in the core. Their bodies are emptied when the module is created; their names stay, as
  `migrations.ts` requires. A farm that ran them already keeps their record and its tables, which the
  module's adoption migration then moves. A core data migration that also touched other tables keeps that
  other part **[default]**.
- Its first migration finds the existing tables, moves them into the module's schema
  (`alter table ... set schema`) and marks the module installed without calling `install`. Data is untouched.
  On a fresh database the same migration creates the tables instead.
- Settings keys, permission names and notification kinds that change to qualified names are renamed in the
  stored values, roles and notifications by the same migration.
- A feature switch that already exists (`stockFeature`, `printBlocksFeature`) stays as the module's own
  setting, the soft off of section 3.1, under its qualified name and with its value **[default]**. A farm that
  had the switch off keeps the module installed with its data, and the release notes point to uninstalling.
- The release notes say: "Print blocks are now a module. If you do not use them, remove the module from
  `PB_MODULES` after uninstalling it with `modules uninstall plastic-barrel/print-blocks`."

## 14. What comes from Drupal

Taken:

- a manifest with id, dependencies with version ranges, a lifecycle mark;
- install and uninstall only, with no disabled state (Drupal 8 removed it for the reasons in section 3.1);
- checks that refuse uninstalling with reasons, and a confirmation that lists what will be deleted;
- per-module migrations whose history stays with the module;
- hooks to alter shared data, and hooks around entity storage;
- permissions, routes and menu items declared by the module, so the web app can show them without running
  the module's code;
- assets that load only where they are used;
- optional integrations that apply only when the other module is there.

Left out:

- discovering hooks by function names, and one global hook namespace: taps are registered in `start`, by a
  module that lists its dependencies;
- module weights: the order comes from the dependency graph;
- a disabled state;
- dependencies written in two files: the version comes from `package.json`;
- uninstall that deletes another module's configuration by a computed dependency: a module that another one
  requires cannot be uninstalled at all;
- cleanup left to a background job: uninstall drops the schema in its transaction;
- `hook_entity_load`.

## 15. Not decided here

- The list of modules and the order of conversion (decision 9).
- Whether the bridge becomes a module.
- How a module's settings section looks beyond "a section of the module": the screens go through the
  better-design review when the host is built.
- A combined scale for a setting that needs two (ADR 0013 already leaves that open).
- Signing or checking third-party packages. The modules folder is trusted as a whole.

## 16. Values the owner did not rule on

| Value | Default |
|---|---|
| Modules folder | `PB_MODULES_DIR`, `/app/modules` in the image, mounted from `./modules` |
| Uninstall checks | a module may list checks that refuse uninstalling with reasons |
| Order of uninstall steps | stop the server, run `modules uninstall`, edit `PB_MODULES`, start |
| Timeout of a storage hook tap | 5 seconds, then the transaction rolls back |
| Built-in roles for a module's permission | the manifest's `grantTo`, applied on install |
| New levels and scales for settings | only in the core |
| Existing feature switches at adoption | kept as the module's own setting, with their values |
| Texts of a module's notification kinds | templates in the manifest, rendered and stored by the core in English and Ukrainian |
| Feature fields in core types during the host phase | internal, not exported; replaced by generic types at each conversion |
| A farm with an explicit `PB_MODULES` that has a converted feature's data | start stops until the module is listed or uninstalled |
| Old core migrations of a converted feature | bodies emptied, names kept |
| When the plan is written | once M3 is merged |
| Test host, start matrix, install and uninstall schema check | as in section 11 |
