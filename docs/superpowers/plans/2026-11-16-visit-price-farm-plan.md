# The price of a visit and the farm plan

Plan for scheduler spec section 18 (`docs/superpowers/specs/2026-10-28-scheduler-design.md`), written on
16 November 2026 after the first day in mode `on`. Section 18.1 says what went wrong and 18.7 has the
replay.

## What changes

| Step | Where | Done when |
|---|---|---|
| 1. A visit value `visitCostS` on `EngineValues`, from the setting `visitCostMin` (person scale, default 120, 0 is free) | `packages/core/src/settings.ts`, `scheduler/model.ts`, `packages/api/src/scheduler-input.ts`, `routes/settings.ts` | the settings tests list the key and its bounds |
| 2. A plate pays for the visits it adds: `Option.addedVisits` and `visitCostS`, ranked with idle time inside one priority; N still weighs idle time alone | `scheduler/decide.ts` (`run`, `option`, `equalSpans`, `compareOptions`, the two walks) | `visit-cost.test.ts`: a plate that ends into a known visit beats three short ones; the price is the person's own; priority does not give way |
| 3. Among equals the plate with more parts wins | `compareOptions` | the same tests, and the existing engine tests stay green with free visits |
| 4. The farm plan step: play whole plans forward with one demand and one set of visits, move printers between plates of level rank | `scheduler/farm-plan.ts`, `decide` in `decide.ts` | `farm-plan.test.ts`: three printers that each count the order for themselves end on the plate of three; a frozen plate stays; a reserved plate holds |
| 5. The decision says so: rule `farm_plan`, `StartDecision.farmPlan`, lines in `explain` | `scheduler/explain.ts`, `packages/api/src/scheduler-decisions.ts`, `packages/web/src/features/scheduler/DecisionPanel.tsx` | the panel test reads the line; `pnpm api:generate` is clean |
| 6. The setting in the app, for the farm and for a person | `packages/web/src/features/settings/` | Ukrainian messages present |
| 7. Replay of 16 November and of the starts made by hand | `tools/scheduler-sim` (mark `visitCostMin`) | numbers in spec 18.7 |

## Notes for the builder

- With every price at 0 the engine has to decide exactly as before: no test of sections 6, 10 and 17
  changes.
- The plays of the farm step call the per-printer run with `lookahead: false`, as the deadline
  forecast does, and never the step itself.
- The span of a plan ends when the visit that clears the last first plate is called. An earlier
  version played to the next morning, and the idle time of the night, which no first plate changes,
  drowned the difference between plans.
- The user documentation has no page for the scheduler or its settings yet (third batch of
  `2026-11-15-user-docs-design.md`), so this change adds none.
