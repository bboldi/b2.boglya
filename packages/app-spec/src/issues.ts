export interface SpecIssue {
  /** JSON Pointer into the submitted App Spec, e.g. /entities/0/fields/2 */
  path: string;
  message: string;
}
