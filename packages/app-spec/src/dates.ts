// Browser-safe date helpers: no schema validator or other runtime-heavy imports (the web CSP forbids eval).
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
/** A date-only value of a `time: "optional"` dateTime Field: all day on that calendar day in the App timezone. */
export const isDateOnly = (value: unknown): value is `${number}-${number}-${number}` => typeof value === "string" && DATE_ONLY.test(value);
