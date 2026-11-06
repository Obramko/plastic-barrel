# 0018. Optional features are modules, installed from a list in the environment

Status: Proposed · Date: 2026-11-05 · Spec: 2.1.6, 5.1.4, 5.1.6, 5.3, 9.4; modules design

## Context

Optional features have grown as switches: stock has `stockFeature`, and print blocks were to get one. A
switch hides screens and skips logic, but the code loads, the routes answer, the tables stay, and core types
name each feature (`PrinterView.bedLevel`, the closed `NotificationKind` union). The owner wants independent
domains that may depend on each other, code that is really absent when a farm does not use it, more hooks,
and an API that people outside the project can write modules against. ADR 0005 gave the core tapable hooks
and a bridge to the remote API, but no unit of optional code with its own data and lifecycle.

## Decision

- A module is a package loaded into the server process. It brings its own tables, routes, hooks, settings,
  permissions, notification kinds and web pieces. An extension stays what ADR 0005 and spec 5.3 describe: a
  separate process on the public API.
- The set of modules is the list in `PB_MODULES`; when the variable is not set, a default set applies.
  Changing the set needs a restart. This is an exception to ADR 0011, which keeps environment variables for
  infrastructure and first-start values: which code runs is a deployment decision.
- A module is installed or not. There is no disabled state. The list only installs; uninstalling is a
  separate command that deletes all of the module's data. A start stops when an installed module is missing
  from the list or cannot be loaded.
- A module id has a vendor scope (`plastic-barrel/print-blocks`). Each module gets its own PostgreSQL schema,
  its own route prefix and qualified names for permissions, settings and notification kinds. It writes only
  to its own tables.
- ADR 0005 is extended with more hook kinds: contribution and alter hooks for shared views, storage hooks
  inside the transaction of an entity's write, contribution and alter hooks for the scheduler's input, and a
  schema alter hook at start. Taps run in the order of the dependency graph, without weights. The scheduler's
  decision function stays pure; modules shape it only through its input.
- A module reaches the core only through `@plastic-barrel/module-api` and, on the web, through
  `@plastic-barrel/web-modules`. A lint rule holds our own modules to this, so a third-party module is built
  the same way.
- Modules run with full trust. Untrusted code is an extension.

## Consequences

A farm runs only the code it lists, and the browser never loads the code of a module that is not installed.
Uninstalling is final, which is the price of having no disabled state; a module that wants a soft off offers
its own setting. Upgrades that turn part of the core into a module need an adoption migration and must keep
the default set working without changes to the environment. Hook payloads, the scheduler's constraint types
and the web slots become a versioned contract. The alter hooks let modules change shared views freely, which
is cheap to use and hard to debug; a development trace of who changed what is part of the design. Repositories
become the only writers of entities that have storage hooks.
