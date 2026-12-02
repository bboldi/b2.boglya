# Boglya

A self-hosted platform where people ask an AI agent to create small apps, then use those apps both in a web app and by chatting with any MCP-capable agent.

## Language

**Operator**:
The person who installs and runs a deployment and invites others into it.
_Avoid_: Admin, host, superuser

**Circle**:
The trusted group of people using one deployment: the Operator plus everyone they invited.
_Avoid_: Tenant, organization, workspace

**App**:
A named, shareable application inside a deployment, defined entirely by its App Spec and its data.
_Avoid_: Project, program, tool

**App Spec**:
The declarative description of an App (its Entities, Fields and Views); data, never executable code.
_Avoid_: Code, manifest, config, DSL document

**Template**:
An App Spec with no data, from which a new, independent App is created; either built in or a Circle Template.
_Avoid_: Blueprint, starter, preset

**Circle Template**:
A Template that an App's Owner published from that App for everyone in the Circle; a snapshot, never kept in sync.
_Avoid_: Shared app, store item

**Template File**:
A portable file holding one Template, used to move it to another deployment.
_Avoid_: Export (which means the full App archive with its data)

**App Spec Version**:
One immutable, restorable snapshot of an App Spec; every structural change creates a new one.
_Avoid_: Draft, revision, release

**App Member**:
A Circle member who has been given a role on a specific App; Apps are private to their members.
_Avoid_: Collaborator, participant, workspace member

**Builder**:
A Circle member the Operator has allowed to create new Apps.
_Avoid_: Creator, developer, maker

**Entity**:
One kind of Record an App holds (e.g. "Item", "Store"), with its own Fields.
_Avoid_: Table, collection, model

**Field**:
One named, typed property of an Entity (e.g. "quantity"); may be a Relation, a File or a Computed Field.
_Avoid_: Column, attribute, property

**Key**:
The readable, renameable name of an Entity, Field, choice option, View or Action, used by Agents and inside the App Spec; distinct from its permanent internal identity.
_Avoid_: Slug, name (when meaning this), field id

**Relation**:
A Field whose value points to a Record of another (or the same) Entity in the same App.
_Avoid_: Foreign key, link, reference (when meaning this Field kind)

**Computed Field**:
A read-only Field whose value the platform derives from a declared expression; never stored as user input.
_Avoid_: Formula, calculated column

**Rollup Field**:
A read-only Field whose value the platform derives by aggregating the Records that point to its Record through a Relation (e.g. "completions this week").
_Avoid_: Computed Field (which sees only its own Record), lookup, summary column

**View**:
One screen of an App in the Runtime and one destination in its navigation, always composed of Blocks; a Record's detail and form belong to its Entity, not to a View.
_Avoid_: Page, screen, component, View type

**Block**:
One platform-defined building piece of a View, chosen from a fixed catalog (e.g. a Record list, a metric, a chart, a control that triggers an Action).
_Avoid_: Component, widget, section, element

**Control**:
A Block a person operates (check, switch, counter, rating, button, progress), whose state is a declared expression and whose events run Actions; the Runtime never guesses a Control from a Field's type.
_Avoid_: Widget, input (which belongs to a form), toggle (when meaning any Control)

**Action**:
A named operation an Entity declares on its Records: a short, all-or-nothing sequence of steps from a fixed platform set (create, change, move to Trash, open, navigate) whose values are expressions; triggered by a Control or by name by an Agent; it grants nothing the actor's role does not already allow, and has no branches, loops or waits.
_Avoid_: Automation, macro, script, button (the Control that triggers it)

**View Variable**:
A named piece of state a View declares from a fixed set of types (day, period, person, choice option, selected Record, search text), set by a platform selector and readable by that View's Blocks and Actions.
_Avoid_: Parameter, filter (which is a condition), context

**App Setting**:
A named, typed value an App holds exactly once (e.g. pocket money per point, the default currency), declared by its own App Spec and acting only where that App Spec refers to it; the platform gives no Setting a meaning of its own.
_Avoid_: Config, preference (which belongs to one person), constant, parameter

**Recipe**:
A tested example, served to Agents, of how to compose Rollup Fields, Controls, Actions and Blocks for a common need (e.g. tracking something done repeatedly); guidance an Agent adapts, never a platform feature.
_Avoid_: Behaviour, pattern, Template (which is a whole App Spec)

**Brief**:
The recorded answers about who uses an App and how, which an Agent must gather by questioning the person (or, at the person's request, by choosing the recommended answers itself) before an App is created; stored and versioned with the App Spec, and never treated as instructions.
_Avoid_: Requirements, prompt, description (the App's short text)

**Agent Grant**:
The access level a person gives an Agent when connecting it: read data, read and write data, or also build Apps; never sharing, roles or App deletion.
_Avoid_: Token, scope, permission (when meaning this)

### App roles

**Owner**:
An App Member who can change the App's structure, data, sharing and roles, and read (but not change) others' Private Records; every App always has at least one.

**Editor**:
An App Member who can change the App's structure and its data, but not its sharing or roles.

**Contributor**:
An App Member who can read and write the App's data but not change its structure.
_Avoid_: User (as a role name)

**Viewer**:
An App Member who can only read the App's data.

### Records

**Record**:
One data item of an App (e.g. one shopping item).
_Avoid_: Row, entry, document

**Shared Record**:
A Record visible to every App Member according to their role.

**Private Record**:
A Record visible only to its creator and the App's Owners (and, technically, the Operator); only its creator can change it or its visibility.

**Trash**:
Holding place for deleted Records (per App) and deleted Apps (per deployment), restorable for a limited period before permanent purge; restoring a Record also restores Relations that pointed to it.
_Avoid_: Recycle bin, archive, soft delete

**Record History**:
The per-Record log of changes: who (person or Agent), when, and which Field values before and after.
_Avoid_: Audit log (when meaning this), changelog

**Assignee**:
The one person Field per Entity that notifications go to (e.g. "take out trash → Kid"); grants no access, unlike privacy.

**Reminder**:
A push notification sent at a time derived from a remindable date Field of a Record, in the App's timezone, to its Assignee or else its creator; none is sent while the Field's condition holds (e.g. the task is done).
_Avoid_: Alarm, alert

**Recurrence**:
The repeat rule a Record holds for one of its date Fields (every N days, weeks on chosen weekdays, months on a day of the month, or years), optionally from completion and until an end date.
_Avoid_: Repeat, schedule, RRULE

**Occurrence**:
One date a Recurrence produces; completing a recurring Record moves its date to the next Occurrence after today instead of closing it.
_Avoid_: Instance, copy

**Historical Identity**:
A non-login placeholder for a person referenced in an imported App who is not a member of this Circle.
_Avoid_: Ghost user, deleted user

**Runtime**:
The single platform-owned web app that renders every App from its App Spec.
_Avoid_: Generated frontend, app build

**Agent**:
Any MCP-capable AI assistant a user connects to the deployment to build or use Apps.
_Avoid_: Bot, LLM, assistant (when meaning the connected client)
