# Operating Boglya M1

## Install on a dedicated hostname

Use a host with Docker Engine and the Compose plugin. Point a dedicated DNS hostname (for example `circle.example.com`) at the host and allow inbound TCP 80/443 and UDP 443. Boglya must live at the **root URL** of that hostname, not under `/boglya` or another path. Use HTTPS outside localhost: browser sessions, passkeys and Agent authorization depend on the stable public origin.

From this repository's root:

```sh
cp .env.example .env
chmod 600 .env
openssl rand -hex 32
```

Put the generated value into `.env` as `BETTER_AUTH_SECRET`, set `DOMAIN=circle.example.com` and `PUBLIC_URL=https://circle.example.com`, then start:

```sh
docker compose --env-file .env -f deploy/compose.yaml up -d --build
```

The blank example secret deliberately prevents startup until you generate your own. Keep `.env` private and backed up separately. Do not commit it or paste it into support reports. The image uses the frozen Node 22.22 and pnpm 11.9.0 versions, builds the browser bundle separately, and retains only production dependencies in the runtime. It runs `boglya serve` as `boglya` (uid 1000), with persistent SQLite data in the `data` volume at `/data`. Bind mounts must already be writable by uid 1000; do not make them world-writable.

Only Caddy publishes ports. The backend's private port is fixed at 3000 in Compose and in the Caddy upstream. `.env`'s `PORT` and `DATA_DIR` are for direct CLI/server use; Compose deliberately uses 3000 and `/data`. Caddy handles HTTPS and streams responses immediately (`flush_interval -1`). Keep the backend inaccessible from untrusted networks: it relies on the reverse proxy's client-IP header. `DCR_ENABLED=false` disables dynamic OAuth client registration by default; enable it only if your Agent client requires that flow. `TRASH_DAYS=30` is the initial retention fallback. `TZ` controls the process environment; **Circle `defaultTimezone` controls scheduled backups**, independently of `TZ`.

For the commands below, this shell helper selects the same configuration every time:

```sh
boglya_compose() { docker compose --env-file .env -f deploy/compose.yaml "$@"; }
```

`deploy/smoke.sh` builds and tests the image locally with an isolated temporary volume. It needs Docker and Node on the test host, uses no host port, withholds setup credentials, and removes only its own container and volume. It does not deploy the service.

### Existing spike installations

The previous staging spike stored `spike.sqlite`; M1 uses `boglya.sqlite`. There is **no automatic import** of spike identities, authorizations or data. Preserve the old volume and backups, perform new M1 setup, and reconnect Agents. uid 1000 is retained so existing staging volumes remain writable. The staging Compose file is separate; the commands above do not update a remote host.

## First Operator and invitations

Inspect startup logs privately with `boglya_compose logs boglya`. Before an Operator exists, the server emits one `setupToken`, valid for 24 hours and usable once. Open `/home/setup` at your public URL, enter that token and create the Operator account. Do not share startup logs: the setup token grants control of the Circle. If the token expires, run `boglya_compose exec boglya boglya setup` for another token.

The Operator can open Admin to create invitations, grant Builder permission and issue account-recovery links. Send invitation and recovery links through a trusted private channel. Invitations expire after seven days; recovery links after one hour. They are single-use credentials. People sign in after joining; they can add passkeys from their account page. Agent connections must be authorized by the person and can be revoked from Connections.

If the Operator cannot sign in, use host access:

```sh
boglya_compose exec boglya boglya recover-operator
```

Open the printed private recovery URL and set a new password. This is a recovery credential, not a log entry to share. Keep the same `PUBLIC_URL`, `DATA_DIR` and `BETTER_AUTH_SECRET` for all CLI commands. `boglya serve`, `setup`, `recover-operator`, `backup` and `restore <dir>` are available in the image. SIGINT/SIGTERM stops serving and drains in-flight work and backups before closing SQLite; allow enough shutdown time for a large active backup.

## Operational status and limits

Docker uses the public `GET /healthz` endpoint to check that the HTTP process is serving. It returns `{ "ok": true }` and accepts the container's localhost Host header. Operator-only `GET /api/admin/status` reports `version`, `commit`, `latestBackupAt` (null before a complete backup) and `errorCount`. Set the build identity when building from a checkout.

```sh
docker build \
  --build-arg BOGLYA_VERSION="$(node -p 'require("./packages/server/package.json").version')" \
  --build-arg BOGLYA_COMMIT="$(git rev-parse HEAD)" \
  -t boglya .
```

At startup Boglya reads `BOGLYA_VERSION` and `BOGLYA_COMMIT` from the environment. It falls back to the server package manifest and, in a checkout, `git rev-parse HEAD`. Missing values are reported as `unknown`. The MCP server version includes a known commit as build metadata, for example `1.2.3+abc123`.

`errorCount` counts observed internal failure events since process startup: HTTP 5xx responses (including authentication-provider 5xx responses), internal MCP request/tool failures, rejected request transports, failed post-commit hooks and scheduled maintenance/shutdown failures. It increments even when `LOG_LEVEL=silent`, resets on restart, and is not a persistent audit trail or a count of distinct incidents. Validation, denied access, missing resources and failed sign-ins do not count. Generic failure messages omit exception details and request payloads; provider debug logging is disabled to keep credentials and Records out of logs. The intentional one-time setup-token log is the exception and must remain private. Check the Admin timestamp and copy backups off-machine instead of treating a green health check as proof of recoverability.

M1 uses one SQLite database and one serving process per data directory. Do not scale replicas against the same volume. Defaults are 20 Apps per Builder, 50,000 Records per App and 60 MCP calls per minute per Agent connection; Circle settings can override these. The Admin page exposes timezone, App quota and Trash retention. App Spec limits and supported M1 features still apply. Backups include authentication material, so both live storage and copies need restricted access. There are no external uploads to back up in M1.

Programmatic compositions can pass `observer` to `startServer` or `mcpHandler`. A factory that builds its endpoint with `mcpHandler(deps)` inherits the server observer. The observer receives only MCP call metadata and committed mutation IDs. Boglya reports denials before body parsing with a null request ID and tool name.

Set `maintenance: 'manual'` on `startServer` to control the scheduled maintenance and Reminder workers. `await server.runMaintenance(now?)` runs a pass on each configured worker using the existing retention and backup schedules. Authentication keeps its normal timers.

## Backups and restore

Container examples:

```sh
boglya_compose exec boglya boglya backup
# Copy the whole directory printed above to private local storage, then off-machine.
umask 077
mkdir -p private-backups
boglya_compose cp boglya:/data/backups/REPLACE_WITH_BACKUP_DIRECTORY private-backups/

# Stop every process sharing /data before restore, including other CLI jobs.
boglya_compose stop boglya
boglya_compose run --rm --no-deps boglya boglya restore /data/backups/REPLACE_WITH_BACKUP_DIRECTORY
# Start only after restore succeeds and the result has been checked.
boglya_compose up -d boglya
```

For an off-machine backup, copy its complete directory back into `/data/backups` while the service is stopped, retaining ownership readable by uid 1000. Do not run another server, backup, recovery or setup command during restore. Never use `docker compose down -v` as a stop command: it destroys the persistent volumes.

Use the same `DATA_DIR`, `PUBLIC_URL`, and `BETTER_AUTH_SECRET` as the server.

- `boglya backup` prints the new backup directory. It can run while the server is serving requests; it does not apply migrations.
- `boglya restore <dir>` replaces the current database from a completed backup. **Stop every server and CLI process using this data directory first, and keep them stopped until restore finishes.** The command does not stop services for you.

Backups live under `DATA_DIR/backups/<timestamp>-<suffix>/`. Each contains `boglya.sqlite` and a versioned `manifest.json` with its SHA-256 checksum. The completed manifest is published last. Keep the entire directory when copying backups elsewhere. These files contain private data and authentication secrets: restrict access and maintain an independent off-machine copy.

### Verified off-host copies

Run `deploy/copy-backup.py BACKUP_ROOT TARGET_DIRECTORY` on a host that can read the scheduled backup directories. It requires Python 3.11 or newer; remote copies also require SSH and rsync at both ends. `BACKUP_ROOT` is the directory containing the timestamped backup directories, not the live database. A remote target uses `user@host:/absolute/path`; a local target can be an off-host mounted filesystem. Target directories must be private and controlled by the Operator.

```sh
# Direct installation or a private bind mount of the container's backups:
python3 deploy/copy-backup.py /srv/boglya/backups backup@backup-host:/srv/private/boglya
# A private off-host mounted filesystem is also supported:
python3 deploy/copy-backup.py /srv/boglya/backups /mnt/off-host/boglya
```

For the default Docker volume, first use `boglya_compose cp boglya:/data/backups private-backups/` into a private host directory and use `private-backups/backups` as `BACKUP_ROOT`. Copy the entire backups directory, not the live SQLite file. An incomplete source copy is skipped. The script selects the newest complete directory by manifest time after checking its source checksum. It transfers only the two existing backup files, verifies the exact manifest and the database checksum at the destination, then publishes the directory by rename. Transfer or verification failure exits nonzero and does not publish a completed copy. Repeating a successful copy verifies the existing destination. Directories and files it creates are private (0700/0600). The backup format is unchanged.

Schedule this after the nightly backup (for example, hourly from a private systemd timer or cron job); use SSH keys and a preverified host key, and alert on nonzero exit status or stale destination backups. The source keeps seven backups; the destination has its own retention policy, so configure and monitor its capacity separately. Verify that this storage is on another machine and survives loss of the Boglya host. Local copies alone do not provide off-host recovery.

### Restore rehearsal checklist

Rehearse before relying on the backup, after infrastructure changes, and periodically. Record the date, source backup's `createdAt`, destination, elapsed recovery time and result privately. The automated `copy-backup.test.ts` rehearses copy → checksum verification → restore in an isolated directory and tests interrupted/damaged copies, including destination corruption. It does not prove that a configured remote host is reachable or survives a host failure.

1. Pick a completed copy **from the off-host destination**, bring its whole directory to a private scratch host/volume, and retain the original copy untouched. Keep the deployment's `.env`/secret recovery material separately available.
2. Use the same Boglya image/version and an isolated `DATA_DIR`/Docker volume. Stop all processes using that directory. Do not point the rehearsal at the production data volume or run `down -v` on production.
3. Run `boglya restore <copied-backup-directory>` with the rehearsal data directory. Require success: manifest checksum, SQLite integrity and foreign-key checks run before atomic replacement. Test one deliberately damaged *scratch copy* too: restore must refuse it and leave the rehearsal database intact.
4. Start the restored server on an isolated hostname/network with the matching `BETTER_AUTH_SECRET`. Keep push delivery and public ingress isolated so a rehearsal cannot send real Reminders. Confirm `/healthz`, then sign in using an account present in the backup. Sessions and Agent connections from the backup must no longer work; a fresh sign-in/reconnection is required.
5. Check one App's Spec Versions, Shared and Private Records as their authorised people, History, Trash and Relations to restored Records. Check account recovery and Owner access without exposing private contents in the rehearsal notes. Confirm a new Record can be written and read back.
6. Record the recovery time and backup age against the Circle's acceptable data loss. Remove only the rehearsal infrastructure and scratch copies. Keep the verified off-host copy and resolve any failed check before declaring recovery ready.

The SQLite online backup API produces a transaction-consistent snapshot while writes continue. M1 stores all application data in one SQLite database. External files are not covered; adding uploads requires coordinating their snapshot with SQLite. Pre-migration `.sqlite` copies are separate from these manifest-backed backups and their retention policy.

The scheduler checks once a minute and backs up at or just after 03:00 in the Circle's current default timezone. It catches up after startup, sleep, or a skipped daylight-saving hour and runs at most once per local date during a server run. A restart after 03:00 may produce another backup. Seven newest complete backups are retained; incomplete or checksum-damaged backup directories older than one hour are removed after a successful backup. Hourly maintenance permanently removes Records beyond `trashDays`, along with their history, permanently removes Apps that have been in the App Trash longer than `trashDays`, with everything that belongs to them, and expires idempotency entries older than 24 hours. A purged App stays in the backups taken before it was purged: restoring such a backup brings it back. A persisted Circle `trashDays` overrides `TRASH_DAYS`; otherwise the environment value applies (default 30). Graceful server shutdown waits for an active backup.

Restore verifies the manifest, checksum, SQLite integrity, and foreign keys in a private staging directory before replacing the database with one atomic file rename. It revokes all restored Agent connections while keeping their history, deletes browser sessions, OAuth access/refresh tokens and consents, outstanding verification and invite/recovery tokens, idempotency entries, and JWT signing keys. People must sign in again and Agents must reconnect. Passwords and passkeys remain as recorded in the backup; restore is not a password reset.

Restore refuses to run when `boglya.sqlite-wal`, `boglya.sqlite-shm`, or `boglya.sqlite-journal` exists. Do not delete those files manually: they can contain committed data. After an unclean stop, let the existing server recover its database and then stop it cleanly before restoring. The file check is a guard, not a cross-process lock; preventing concurrent startup remains the operator's responsibility. Invalid backups leave the existing database intact. Restore does not provide a power-loss durability guarantee beyond SQLite and the filesystem; keep the original backup until the restored server has been checked.

## Production deploys (boglya.b2ss.com)

The project's own production instance runs on the same VPS as staging, next to it: `/opt/boglya` (compose file and private `.env`), container port `127.0.0.1:3200`, its own `boglya_data` volume. The host Caddy proxies `boglya.b2ss.com` to it (`/etc/caddy/conf.d/boglya.caddy`, with `flush_interval -1` for live updates).

A push to `main` runs `.github/workflows/deploy-production.yml`: typecheck and unit tests, then the image is built, sent over SSH and tagged. Before the switch the running server takes a backup (`boglya backup`), and the image being replaced is kept as `boglya:previous`. Push (VAPID) keys are generated into `.env` once and preserved afterwards (`deploy/configure-push.py`).

Roll back to the previous image (on the VPS, as the deploy user):

```sh
cd /opt/boglya
docker tag boglya:previous boglya:production
docker compose up -d
```

A rollback does not undo database migrations. If the new version migrated the database, restore the pre-deploy backup as described in [Backups and restore](#backups-and-restore).
