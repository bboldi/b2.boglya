# The CSP stays strict for scripts and allows inline styles

The Runtime shipped with `script-src 'self'` and `style-src 'self'`, and the redesign plan required components to produce no inline styles at all. That excluded most component libraries and forced every dynamic presentation (a progress width, a computed App colour, overlay positioning) into precompiled classes or SVG. We keep `script-src 'self'` unchanged and allow inline styles.

The script rule is the one that matters. App Specs are written by Agents, Records by other Circle members, and Template Files come from other deployments; if a rendering bug ever let such content through as markup, the script rule stops it from running in a signed-in session. Inline styles cannot execute code, so the cost of allowing them is small, and it lets the Runtime adopt shadcn and render dynamic Blocks directly.

## Consequences

No App Spec content is ever rendered as HTML or as a style value taken verbatim from the Spec: colours and sizes still come from closed token sets. The build and end-to-end CSP checks keep failing on any script violation and stop failing on inline styles. Dropping the CSP entirely was rejected; no library needs it.
