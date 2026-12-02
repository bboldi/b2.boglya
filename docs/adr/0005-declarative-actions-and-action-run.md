# Entities declare Actions; Agents run them by name

The PRD listed named actions as a v1 non-goal, and quick toggles were meant to cover "mark as bought". They cannot express "I did this habit today", which creates a related Record with one tap, so every such step went through a form. An Entity now declares Actions on its Records. An Action has a Key and is a short, all-or-nothing sequence of steps from a closed set of verbs (create, change, move to Trash, open, navigate). Step values are expressions, and a step's target may be Records selected by a filter. There are no branches, loops or waits.

An Action grants nothing: it does only what the actor's role already allows, and is hidden otherwise. Agents run it through one generic `action_run` tool, so the tool set stays fixed with no per-App tools.

## Considered Options

- **No new tool; Agents repeat the Action with `records_*` calls.** Rejected: the Agent would re-implement the steps and could drift from what the web Control does.
- **Declaring Actions inside Blocks.** Rejected: an Action shared by several Blocks would repeat, and `action_run` would need a View-and-Block path.
- **One step per Action.** Rejected: related changes ("add to the shopping list and mark as ordered") would need two taps and could be left half done.
- **Conditional steps.** Rejected: that is automation; what a tap does must be readable from the Spec at a glance and reversible.
- **A done condition on the Action** with a platform rule that a done Action cannot run again. Replaced by ADR 0007: the Control holds the state, and "check" and "uncheck" are two Actions.
- **Actions that raise privileges** (a Viewer may tick). Rejected: it breaks the single permission model.

## Consequences

Steps run in one transaction with the same validation, Record History and idempotency as Record writes. The Runtime offers undo after an Action, built on Trash and Record History. `action_run` accepts the same context a Control supplies (for example a day), so an Agent can do what a person does in a View.
