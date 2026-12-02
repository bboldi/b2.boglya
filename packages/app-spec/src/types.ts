// Hand-written mirror of schema/app-spec.schema.json and schema/brief.schema.json. Keep in sync with the schemas.

export type Color = "gray" | "red" | "orange" | "yellow" | "green" | "teal" | "blue" | "purple" | "pink";

/** Server-assigned ID, e.g. "a_a1b2c3d4". Absent on new elements. */
interface Identified { id?: string }

export interface ChoiceOption extends Identified {
  key: string;
  label: string;
  color?: Color;
}

// ---- Expressions and filters ----

export type ExprFn =
  | "add" | "sub" | "mul" | "div" | "round"
  | "eq" | "ne" | "lt" | "lte" | "gt" | "gte"
  | "and" | "or" | "not" | "if" | "coalesce" | "isEmpty"
  | "today" | "now" | "daysBetween" | "addDays"
  | "concat" | "lower" | "upper" | "length";

export type RelativeDate =
  | "today" | "yesterday" | "tomorrow"
  | "thisWeek" | "lastWeek" | "nextWeek"
  | "thisMonth" | "lastMonth" | "thisYear"
  | "next7Days" | "last7Days" | "last30Days"
  | "past" | "future";

export type FilterOp = "eq" | "ne" | "lt" | "lte" | "gt" | "gte" | "contains" | "in" | "isEmpty" | "isNotEmpty";

export type AggFn = "count" | "sum" | "avg" | "min" | "max";
export type StreakPeriod = "day" | "week" | "month";
export type PeriodUnit = "week" | "month" | "year";

/** `today`, `me`, `view.<name>` or `app.<key>`. */
export type VarName = "today" | "me" | `view.${string}` | `app.${string}`;

export interface AggExpression { agg: AggFn; from: string; via: string; field?: string; where?: Filter }
export interface StreakExpression {
  streak: { from: string; via: string; dateField: string; period: StreakPeriod; atLeast: number; where?: Filter };
}

export type Expression =
  | { field: string }
  | { value: string | number | boolean; type?: "decimal" | "date" | "dateTime" }
  | { fn: ExprFn; args?: Expression[] }
  | AggExpression
  | StreakExpression
  | { var: VarName }
  | { this: "$id" };

export type FilterValue =
  | string | number | boolean
  | (string | number)[]
  | { relative: RelativeDate }
  | { currentPerson: true }
  /** `offset` is only for a declared period View Variable, in calendar units. */
  | { var: VarName; offset?: -1 }
  /** A Field key of the Record the filter belongs to, or "$id" for that Record itself. */
  | { this: string };

export interface Condition {
  /** A Field key, or $createdBy | $createdAt | $updatedAt | $visibility. */
  field: string;
  op: FilterOp;
  value?: FilterValue;
}

export type Filter = { and: Filter[] } | { or: Filter[] } | { not: Filter } | Condition;

export interface SortKey {
  /** A Field key, or $createdAt | $updatedAt. */
  field: string;
  direction?: "asc" | "desc";
}
export type Sort = SortKey[];

// ---- Conditional presentation ----

export type EmphasisValue = "neutral" | "emphasised" | "success" | "warning" | "danger" | "subdued";
export type Emphasis = EmphasisValue | { when: Expression; use: EmphasisValue; label?: string }[];

interface Presentation { visibleWhen?: Expression; emphasis?: Emphasis }

/** A Field of the Entity in scope: its key, or an object that adds conditional presentation. */
export type FieldRef = string | ({ field: string; editable?: boolean } & Presentation);

// ---- Fields ----

interface FieldBase extends Identified {
  key: string;
  label: string;
  description?: string;
  required?: boolean;
}

/**
 * A Reminder is sent `before` the date (an ISO 8601 duration). It is not sent while `unless` holds for the Record:
 * a filter over stored Fields of the same Entity with literal values (README.md §3.4).
 */
export interface Remind { before: string; unless?: Filter }

export interface AppSettingRef { var: `app.${string}` }
export type DisplayLabel = string | AppSettingRef;

export type TextFormat = "email" | "phone" | "url";
export interface TextField extends FieldBase { type: "text"; format?: TextFormat; maxLength?: number; suggestions?: string[]; default?: string | AppSettingRef }
export interface LongTextField extends FieldBase { type: "longText"; maxLength?: number; default?: AppSettingRef }
export interface NumberField extends FieldBase {
  type: "number"; display?: "rating"; integer?: boolean; min?: number; max?: number; unit?: string; default?: number | AppSettingRef;
}
export interface DecimalField extends FieldBase {
  type: "decimal"; scale?: number; min?: string; max?: string; currency?: DisplayLabel; unit?: DisplayLabel; default?: string | AppSettingRef;
}
export interface BooleanField extends FieldBase { type: "boolean"; default?: boolean | AppSettingRef }
export interface DateField extends FieldBase { type: "date"; default?: AppSettingRef; defaultToday?: boolean; remind?: Remind }
export interface DateTimeField extends FieldBase { type: "dateTime"; time?: "optional"; defaultNow?: boolean; remind?: Remind }
export interface RecurrenceField extends Omit<FieldBase, "required"> { type: "recurrence"; of: string; required?: false }
export interface ChoiceField extends FieldBase { type: "choice"; options: ChoiceOption[]; default?: string | AppSettingRef }
export interface MultiChoiceField extends FieldBase { type: "multiChoice"; options: ChoiceOption[]; default?: string[] }
export interface PersonField extends FieldBase { type: "person"; default?: AppSettingRef; defaultCurrentPerson?: boolean }
export interface RelationField extends FieldBase { type: "relation"; target: string }
export interface FileField extends FieldBase { type: "file"; accept?: "image" | "any"; maxFiles?: number }
export interface ComputedField extends Omit<FieldBase, "required"> {
  type: "computed";
  resultType: "text" | "number" | "decimal" | "boolean" | "date";
  scale?: number;
  integer?: boolean;
  currency?: DisplayLabel;
  unit?: DisplayLabel;
  expression: Expression;
  required?: false;
}
export interface RollupField extends Omit<FieldBase, "required"> {
  type: "rollup";
  resultType: "number" | "decimal" | "boolean" | "date";
  scale?: number;
  currency?: DisplayLabel;
  unit?: DisplayLabel;
  expression: Expression;
  required?: false;
}

export type Field =
  | TextField | LongTextField | NumberField | DecimalField | BooleanField | DateField | DateTimeField
  | RecurrenceField | ChoiceField | MultiChoiceField | PersonField | RelationField | FileField | ComputedField | RollupField;

export type FieldType = Field["type"];

// Settings use the stored Field value rules; an integer is a number Field with integer: true.
export type AppSetting = FieldBase & (
  | { type: "text"; maxLength?: number; suggestions?: string[]; default?: string }
  | { type: "integer"; min?: number; max?: number; unit?: string; default?: number }
  | { type: "decimal"; scale?: number; min?: string; max?: string; currency?: string; unit?: string; default?: string }
  | { type: "boolean"; default?: boolean }
  | { type: "date"; default?: string }
  | { type: "choice"; options: ChoiceOption[]; default?: string }
  | { type: "person"; default?: string }
);
export type StoredSetting = WithId<AppSetting> extends infer S
  ? S extends { options: ChoiceOption[] } ? Omit<S, "options"> & { options: StoredOption[] } : S
  : never;

// ---- Actions ----

export type VariableType = "day" | "period" | "person" | "option" | "record" | "text";

/** A View Variable an Action reads, with its type. `entity` for option and record; `field` for option. */
export interface ActionNeed { name: string; type: VariableType; entity?: string; field?: string }

/** Field key to value: an expression, or null to clear the Field (update only). */
export type StepValues = Record<string, Expression | null>;

export interface CreateStep { create: string; values: StepValues }
/** `pick: "latest"` (only with `where`): act on the most recently created match instead of all matches. */
export interface UpdateStep { update: string; where?: Filter; pick?: "latest"; values: StepValues }
export interface TrashStep { trash: string; where?: Filter; pick?: "latest" }
export interface OpenStep { open: "form" | "detail" }
export interface NavigateStep { navigate: string }
export type ActionStep = CreateStep | UpdateStep | TrashStep | OpenStep | NavigateStep;

export interface Action extends Identified {
  key: string;
  label: string;
  description?: string;
  needs?: ActionNeed[];
  steps: ActionStep[];
}

// ---- Controls ----

interface ControlBase extends Presentation { label?: string }

export interface CheckControl extends ControlBase {
  control: "check"; state?: Expression; field?: string; on?: { check?: string; uncheck?: string };
}
export interface SwitchControl extends ControlBase {
  control: "switch"; state?: Expression; field?: string; on?: { on?: string; off?: string };
}
export interface CounterControl extends ControlBase {
  control: "counter"; state?: Expression; field?: string; target?: Expression; on?: { increment: string; decrement?: string };
}
export interface RatingControl extends ControlBase { control: "rating"; field: string }
export interface ButtonControl extends ControlBase { control: "button"; icon?: string; on: { press: string } }
export interface ProgressControl extends ControlBase {
  control: "progress"; state: Expression; target: Expression; shape?: "bar" | "ring";
}
export type Control = CheckControl | SwitchControl | CounterControl | RatingControl | ButtonControl | ProgressControl;
export type ControlKind = Control["control"];

/** Labelled row actions; success reuses the presentation tone vocabulary. Items are positional, without ids. */
export interface SwipeItem {
  action: string;
  icon?: string;
  label?: string;
  tone?: Extract<EmphasisValue, "neutral" | "success" | "warning" | "danger">;
  /** Only item 0; never on an Action containing a trash step. */
  full?: boolean;
}
export interface Swipe { start?: SwipeItem[]; end?: SwipeItem[] }

/** One per-row part of a data Block: a Field or a Control. */
export type RowPart = FieldRef | Control;

// ---- Views, View Variables and Blocks ----

/** A relative date that bounds a day variable: `min` is its first day, `max` its last. */
export type DayBound = Exclude<RelativeDate, "past" | "future">;

export type ViewVariable = { label?: string } & (
  | { name: string; type: "day"; default?: "today" | "yesterday" | "tomorrow"; selector?: "strip" | "picker"; min?: DayBound; max?: DayBound }
  | { name: string; type: "period"; unit: PeriodUnit }
  | { name: string; type: "person" }
  /** `orEmpty`: while an option is chosen, an `eq` condition on this variable also matches Records whose Field is empty. */
  | { name: string; type: "option"; entity: string; field: string; orEmpty?: boolean }
  | { name: string; type: "record"; entity: string; selectFirst?: boolean }
  | { name: string; type: "text" });

export type BlockWidth = "full" | "half" | "third";
interface BlockBase extends Presentation { width?: BlockWidth }

/** Explicit creation defaults, never inferred from a Block filter. Relations stay fixed to this context. */
export interface BlockCreate { values: Record<string, string | number | boolean | string[] | { var: `view.${string}` | `app.${string}` }>; primary?: boolean; label?: string }

interface DataBlockBase extends BlockBase {
  entity: string;
  label?: string;
  filter?: Filter;
  sort?: Sort;
  fields?: FieldRef[];
  leading?: RowPart;
  supporting?: RowPart[];
  trailing?: RowPart;
  rowEmphasis?: Emphasis;
  dates?: "relative" | "absolute";
  overdue?: string;
  create?: boolean | BlockCreate;
  quickAdd?: boolean;
  /** Name of a record View Variable that selecting a row sets. */
  select?: string;
}
/** `refine: true` lets a person filter and sort the Block for themselves in the Runtime (README.md §5.2 rule 7). */
interface Refinable { refine?: boolean }
export interface ListBlock extends DataBlockBase, Refinable { type: "list"; swipe?: Swipe }
export interface CardsBlock extends DataBlockBase, Refinable { type: "cards" }
export type TableTotal = "sum" | "avg" | "min" | "max" | "count";
export interface TableBlock extends DataBlockBase, Refinable {
  type: "table";
  /** Full-query aggregates by displayed numeric Field key. count counts nonempty values. */
  totals?: Record<string, TableTotal>;
}
export interface BoardBlock extends DataBlockBase { type: "board"; groupBy: string; sum?: string }
export interface CalendarBlock extends DataBlockBase { type: "calendar"; swipe?: Swipe; dateField: string; mode?: "day" | "agenda"; agendaDays?: number; /** A `day` View Variable of the View that holds the day shown. */ day?: string }
export type DataBlock = ListBlock | CardsBlock | TableBlock | BoardBlock | CalendarBlock;

export interface HeadingBlock extends BlockBase { type: "heading"; text: string }
export interface TextBlock extends BlockBase { type: "text"; text: string }
export interface SectionBlock extends BlockBase { type: "section"; label: string; blocks: LeafBlock[] }

/** A stand-alone Control. With `record` it works on the selected Record; without, it has no Record. */
export type ControlBlock = Control & { type: "control"; width?: BlockWidth; entity: string; record?: string };

export interface QueryAggregate { agg: AggFn; field?: string }
export interface MetricBlock extends BlockBase {
  type: "metric"; label: string; entity: string; filter?: Filter; value: QueryAggregate;
  compare?: { label: string; filter: Filter };
}
export interface ChartBlock extends BlockBase {
  type: "chart"; chart: "bar" | "line" | "pie"; label?: string; entity: string; filter?: Filter; value: QueryAggregate;
  groupBy: { field: string; bucket?: "day" | "week" | "month" | "year" };
}
export interface HeatmapBlock extends BlockBase {
  type: "heatmap"; label?: string; entity: string; filter?: Filter; dateField: string; weeks?: number;
}

export type LeafBlock = DataBlock | HeadingBlock | TextBlock | ControlBlock | MetricBlock | ChartBlock | HeatmapBlock;
export type Block = LeafBlock | SectionBlock;
export type BlockType = Block["type"];

export interface View extends Identified {
  key: string;
  label: string;
  variables?: ViewVariable[];
  blocks: Block[];
}

// ---- Entity and App ----

export interface DetailLayout { fields?: FieldRef[]; groups?: { label: string; fields: FieldRef[] }[] }
export interface FormLayout { fields?: string[]; groups?: { label: string; fields: string[] }[] }

export interface Entity extends Identified {
  key: string;
  label: string;
  description?: string;
  allowPrivate?: boolean;
  titleField: string;
  assigneeField?: string;
  completedBy?: string;
  fields: Field[];
  detail?: DetailLayout;
  form?: FormLayout;
  actions?: Action[];
  assert?: { when: Expression; message: string }[];
}

export interface Theme {
  density?: "comfortable" | "compact";
  shape?: "round" | "soft" | "square";
  mode?: "auto" | "light" | "dark";
  rows?: "list" | "divided" | "cards";
}

export interface AppSpec {
  dslVersion: "2";
  name: string;
  description?: string;
  icon?: string;
  accentColor?: Color;
  timezone?: string;
  reminderTime?: string;
  /** Phone navigation; omitted means menu. Wide screens always use the sidebar. */
  navigation?: "menu" | "tabs";
  theme?: Theme;
  settings?: AppSetting[];
  entities: Entity[];
  /** Omitted: the Runtime derives one list View per Entity. */
  views?: View[];
}

// ---- Stored form: Settings, Entities, Fields, options, Actions and Views carry their server id. Blocks and View Variables have none. ----

export type WithId<T> = T & { id: string };
export type StoredOption = WithId<ChoiceOption>;
export type StoredField = WithId<Field> extends infer F
  ? F extends { options: ChoiceOption[] } ? Omit<F, "options"> & { options: StoredOption[] } : F
  : never;
export type StoredAction = WithId<Action>;
export type StoredView = WithId<View>;
export type StoredEntity = Omit<WithId<Entity>, "fields" | "actions"> & { fields: StoredField[]; actions?: StoredAction[] };
export type StoredSpec = Omit<AppSpec, "entities" | "views" | "settings"> & { settings?: StoredSetting[]; entities: StoredEntity[]; views?: StoredView[] };

// ---- Brief (schema/brief.schema.json) ----

export type BriefBy = "person" | "agent";
export type BriefQuestion = "people" | "daily" | "done" | "numbers" | "sharing" | "elsewhere";
export type OpenQuestionKey =
  | `app-setting:${string}` | "tracked-per-person" | "undo-missing" | "backfill" | "yes-no-meaning" | "no-primary-activity" | "private-option" | "empty-numbers";

export interface BriefAnswer { text: string; by: BriefBy }
/** At most one of `action`, `create` and `field`; with none, the activity is looking at the View. */
export interface BriefActivity { text: string; view: string; action?: string; create?: string; field?: string }
export interface BriefDecision { question: OpenQuestionKey; answer: string; by: BriefBy }

export interface Brief {
  mode: "grill" | "auto";
  answers: Record<BriefQuestion, BriefAnswer>;
  activities: BriefActivity[];
  decisions?: BriefDecision[];
}
