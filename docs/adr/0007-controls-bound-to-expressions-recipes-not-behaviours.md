# Controls are bound to expressions; common needs are Recipes, not platform Behaviours

The pilot Runtime drew every quick-toggle yes/no Field as a to-do check, so a habit's "Active" Field looked like "done today". The Spec could not say what a Control means. We first agreed on Behaviours: a closed set of declarations on an Entity (completion, tracking, amount, status flow) that the platform would understand. Working through tracking alone needed platform decisions on daily, counted and weekly forms, per-person or shared completion, unchecking and backfilling. Every new kind of App would have repeated that.

Instead the protocol is general. Expressions aggregate over Records one Relation away (count, sum, filter, period, consecutive-period streak) and read the current day, the current person and View Variables. A Control has a kind (check, switch, counter, button, progress), a state expression and Actions for its events. Expressions may also decide visibility and pick an emphasis from a closed set. A habit check, a stock reorder button and a budget bar are the same mechanism. Common needs are served to Agents as Recipes: tested examples to adapt, with no platform code behind them.

## Considered Options

- **Behaviours as platform features.** Rejected as above: the platform would have to learn every domain.
- **Behaviours as a visible shorthand over primitives.** Deferred, not rejected: a Recipe that proves stable may later become a shorthand without changing stored Specs.
- **Smart purpose-built Blocks** (habit ring, heatmap with built-in logic). Rejected earlier for the same reason.

## Consequences

The Runtime never infers a Control from a Field's type; a plain yes/no Field is a switch. The expression language stays total and bounded: no loops, no user functions, one Relation hop per expression (further reach by chaining derived values), with size, depth and query budgets enforced by the validator and the server. More now depends on the Agent writing correct expressions, so `spec_validate` type-checks them, `apps_describe` explains what each Control does, and the Brief (ADR 0008) is checked against the Spec.

The November 2026 follow-up adds `editable: true` on data Block Field references for stored text, number, decimal, choice, date and dateTime Fields. It opens a one-Field Sheet; authorization still decides whether the person may edit. This is an explicit interaction, including for titles and empty values. Boolean Fields continue using Controls. Only generated fields of an authored bare table enable stored number/decimal/choice editing by default; default Views remain lists. Entity detail layouts reject the opt-in.
