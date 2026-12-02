# Creating an App requires a Brief gathered by questioning the person

A general protocol (ADR 0007) lets an Agent express almost any use, which means the Agent must know the use before it writes the Spec. The first Apps showed what happens otherwise: plausible Entities with screens nobody would use daily. The PRD asked Agents to "ask only blocking questions" so that an App exists in minutes. We reverse that: `app_create` is rejected without a complete Brief, the recorded answers about who uses the App and how. The Agent questions the person in rounds with recommended answers. The person may ask for an "auto grill", in which the Agent picks the recommended answers itself and the Brief records that.

The server has no LLM, so it does not invent questions. It supplies a short fixed list for every App, `spec_validate` derives open questions from the draft Spec by rule, and the server checks the Brief against the Spec. It cannot verify that the person was really asked; required, concrete answers steer the Agent strongly, and that is accepted.

## Considered Options

- **Advice only.** Rejected: a hasty Agent skips it, and the cost shows up as a useless App.
- **Step-by-step wizard tools.** Rejected: server-side conversation state and a rigid flow, against the stateless MCP endpoint.

## Consequences

The Brief is stored and versioned with the App Spec and returned by `apps_describe`, so a later Agent learns why the App is the way it is. It is untrusted data and never acts as instructions. `app_update_spec` is stopped only when the change raises a new open question or contradicts the Brief. A Template carries its own Brief. "An App in minutes" is no longer a goal; "an App that fits how it is used" is.
