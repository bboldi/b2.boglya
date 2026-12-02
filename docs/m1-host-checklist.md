# M1 production host acceptance

The local Task 22 HTTP/MCP/CLI and browser acceptance suite is automated. Production M1 acceptance is **PENDING**: no M1 VPS deployment or host run was performed for this task. The Task 21 local Docker smoke passed; it does not establish the Linux VPS/HTTPS gate.

The 2026-11-05 Task 0 spike proved OAuth and probe tools on claude.ai, Claude Code and ChatGPT. They did **not** run the M1 Shopping List application. Keep those earlier results separate from this table.

## Results to fill during the authorized VPS session

Record the exact server commit/image digest and client version (or web client, account tier and browser version), UTC date, and a redacted evidence path/link. Mark PASS only after every step for that row succeeds; record failures and follow-up issues explicitly. Never include session cookies, setup/recovery tokens, authorization codes, client assertions or access/refresh tokens in evidence.

| Gate | Result | Server commit / image | Host / browser version | Run date (UTC) | Evidence / issue |
|---|---|---|---|---|---|
| Fresh M1 Linux VPS install, HTTPS, Operator setup and recovery | **PENDING** | — | Linux / Docker / Compose / Caddy: — | — | — |
| claude.ai OAuth + Shopping List conversation + live web changes | **PENDING** | — | claude.ai web / tier / browser: — | — | — |
| Claude Code OAuth + Shopping List conversation + live web changes | **PENDING** | — | `claude --version` / browser: — | — | — |
| ChatGPT OAuth + Shopping List conversation + live web changes | **PENDING** | — | ChatGPT web / tier / browser: — | — | — |

## VPS prerequisites

1. With deployment authorization, follow [the operator guide](operator.md) to install the compose example on a fresh Linux VPS with valid HTTPS. Record the commit and image digest. Set `PUBLIC_URL` to the HTTPS origin; use `$PUBLIC_URL/mcp` for every host.
2. Redeem the CLI setup token in the browser, create the Operator, and verify password sign-in. Run `boglya recover-operator` using the operator guide's container invocation, redeem its private URL, and confirm the new password signs in while the old session is rejected.
3. Use a Builder account for the host conversations. Check its Builder status in Admin. An Agent's Build grant does not confer Builder status or bypass App roles.
4. Keep CIMD enabled and DCR at its production default, **off**. The local acceptance helper enables DCR only for its disposable test clients. Do not enter a hardcoded client ID or secret into the hosts.
5. Open the production web application in a second browser tab signed in as the same person. Use a distinct App name for each host's run so previous data cannot satisfy a check accidentally.

## Connect each host

### claude.ai

1. Open Connectors in Settings/Customize and add a custom connector named Boglya M1. Enter `$PUBLIC_URL/mcp`; leave client ID and secret empty.
2. Connect, sign in to Boglya, verify the consent page's Agent identity and redirect host, choose **Build**, and allow access.
3. Enable the connector in a conversation and run the common Shopping List sequence below. Record the actual client metadata and callback host shown, without credentials.

Primary source: [Claude connector authentication](https://claude.com/docs/connectors/building/authentication.md).

### Claude Code

1. Record `claude --version`, then register the remote HTTP server:

   ```sh
   claude mcp add --transport http boglya "$PUBLIC_URL/mcp"
   ```

2. Start the interactive `claude` client. Run `/mcp`, select `boglya`, and choose Authenticate. Complete the Boglya browser login and **Build** consent. A loopback callback may use a different port on each run; record its host/port from consent.
3. Return to the interactive conversation and run the common sequence below. OAuth requires the interactive authentication flow.

Primary source: [Claude Code MCP documentation](https://code.claude.com/docs/en/mcp).

### ChatGPT

1. Enable developer mode where permitted by the account/workspace. In Apps/custom MCP server settings, create Boglya M1 with URL `$PUBLIC_URL/mcp` and authentication **OAuth**. Use automatic client metadata; do not supply a static client ID or secret.
2. Connect, sign in to Boglya, check the consent identity and redirect host, choose **Build**, and allow access.
3. Enable/select the App in a conversation and run the common sequence below. Record the account tier and browser version; hosted UI labels may differ by account.

Primary sources: [Connect from ChatGPT](https://developers.openai.com/apps-sdk/deploy/connect-chatgpt), [Apps SDK authentication](https://developers.openai.com/apps-sdk/build/auth).

## Common Shopping List sequence — repeat for all three hosts

1. Ask: “Using Boglya, find the built-in Shopping List template and create an App from it named `M1 <host> Shopping List`. Give me the App link.” Confirm the host uses `templates_list` and `app_create`, and the link opens the App in the production browser. Record its App ID and URL.
2. Leave that App's **To buy** view open. Ask: “Add milk, quantity 2, store Lidl, and bread, quantity 1, store Aldi to this Boglya Shopping List.” Confirm both `records_create` results have distinct IDs and appear in the already-open browser without reload, within two seconds of the successful mutation. Capture the tool result and browser evidence with timestamps.
3. Ask: “Query this Shopping List for items at Lidl that are not bought. Tell me their names and quantities.” Confirm `records_query` returns milk, quantity 2, and excludes bread. The answer must come from the tool result.
4. Ask: “Mark the milk Record as bought.” Confirm `records_update` targets the existing Record ID. Milk disappears live from **To buy** without reload and remains in **All items** with Bought checked.
5. Change bread's quantity in the browser, save, then ask the host to query the current bread Record. Confirm the tool returns the saved value. Ask the host to complete bread and watch the browser update live again.
6. Record the full sequence's result in the host table, including commit/image, client version, date, App/Record IDs and redacted evidence. If a host cannot finish, keep its row PENDING or mark FAIL with the specific failed step; do not borrow another host's evidence.

The accepted refresh assumption remains based on the Task 0 live rotation results and local OAuth tests. Live `insufficient_scope` step-up remains deferred, as already agreed; this checklist does not claim to have verified it. M2 features, an external dependency audit, and deployment automation are outside Task 22.

## Local verification

Run from the repository root:

```sh
pnpm -r typecheck
pnpm test
pnpm --filter @boglya/web e2e
```

The web E2E command builds and serves the production bundle with its actual CSP. Axe scans Login, Home, Table, RecordForm and Consent without disabling rules or bypassing CSP; complete reports are attached to Playwright test results. CI installs matching Chromium and runs the same browser suite after types and unit/integration tests.
