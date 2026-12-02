# Views are composed of Blocks from a fixed platform catalog

In dslVersion 1 a View was one of seven fixed types over one Entity, and the 2026-11-06 redesign plan ruled that component names must never appear in an App Spec. Two visual revamps under that rule still left Apps feeling like database administration screens, because an Agent could not compose a screen (a "Today" checklist next to weekly progress). From dslVersion 2 a View is always a list of Blocks chosen from a fixed, versioned platform catalog, arranged in rows with a width from a closed set. The App Spec stays data: no code, CSS, HTML or coordinates. How Blocks get their values and what Controls do is in ADR 0007.

## Considered Options

- **More options on the seven View types.** Cheap and safe, but one View would still show one listing.
- **An open server-driven component tree** with bindings, conditions and expressions. Most flexible, but hard to validate and hard for an Agent to write well.
- **Type presets next to Blocks.** Rejected once backward compatibility was dropped: two ways to describe the same screen.

## Consequences

dslVersion 1 App Specs are rejected, not migrated. Since 2026-11-12 dslVersion 2 is the only App Spec, and a database migration deleted the remaining dslVersion 1 Apps with their data; an App that was needed is rebuilt. A Record's detail and form belong to its Entity and are no longer Views or navigation destinations. Whatever an Agent leaves out (an App with no Views, a Block with no Field list) the Runtime decides at render time, so platform improvements reach existing Apps without a new App Spec Version. The Block catalog becomes a published contract: removing or changing a Block is a dslVersion change.
