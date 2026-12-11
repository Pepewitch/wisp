# Daemon, config, models, API

## The daemon

When a command fails with `cannot reach wispd`, restart the daemon through its
supervisor, which the `supervisor` check in `wisp doctor` names (for example
`brew services restart wisp`, or `systemctl --user restart wisp`). The
error's own hint, `wisp serve`, starts it unsupervised.

`wisp serve` runs wispd in the foreground. It must be supervised, because an
unsupervised daemon dies with its shell or container. Any of:

- container entrypoint: `while true; do wisp serve; sleep 1; done`
- supervisord: reproduce `KillMode=process` (signal only the daemon, not its
  process group), `UMask=0077`, `Restart=always` / `RestartSec=2`, and a
  user-session `HOME` plus a `PATH` that reaches harness binaries. To let
  `wisp update` restart it, name the program `wisp` and explicitly set
  `WISP_UPDATE_SUPERVISOR=supervisord`. Worked example:
  [Run without systemd](../../../docs/INSTALL.md#run-without-systemd)
- systemd: `ExecStart=/usr/local/bin/wisp serve`, `Restart=always`
- Homebrew on macOS: `brew services start wisp` (launchd)

Liveness: `GET /api/health`. The authenticated `GET /api/diagnostics` also
reports the running daemon's `pid`, `startedAt` and `uptimeSeconds`, so a
restart shows even to a poller that never saw the daemon go away, and as
`github` its GitHub spend over the last hour, what GitHub reports is left, and
any rate-limit pause ([GitHub's rate limit](../../../docs/PR-AUTOPILOT.md#githubs-rate-limit)). `wisp doctor` is the full self-check (harness CLIs and their auth, git
identity, every registered project, `gh` and `gh auth status`, config files
and token length, daemon reachability, terminal origins, unclean restarts, the
last self-update, background loops, webhook delivery and the GitHub budget) and exits 1 naming
what failed. Its harness and auth probes are spawned in the CLI's own process,
so they describe the invoking shell's environment; the `daemon`, `terminal
origins`, `background loops`, `webhooks` and `github budget` checks ask the running daemon
directly. A daemon that exits without its graceful stop (a crash, a kill, an
out-of-memory end) is logged at the next boot and recorded in
`daemon-exits.json`; doctor warns when two or more happened in the last hour.
The last self-update's outcome is kept in `update-last.json`. The daemon's own
log lines start with an ISO-8601 UTC timestamp. Under a supervisor whose environment differs, a green
harness line can accompany a turn that fails to authenticate — confirm with
one real task. Crash recovery (re-adopting running tasks) is the daemon's job;
process restart is the supervisor's.

## Browser and desktop clients

`wisp token` prints the browser URL and access token for the daemon selected by
the CLI profile. The browser runtime controls that one daemon. It keeps the
token in origin-scoped storage and sends it as a bearer credential on every
hop — API requests, event streams, the terminal socket's first frame, and
attachment media. No cookie authenticates anything. It remains independently
usable without Wisp Desktop.

On Apple Silicon, install the desktop interface and daemon together with:

```sh
brew install Pepewitch/tap/wisp Pepewitch/tap/wisp-desktop
```

The Cask depends on the separate `wisp` Formula, so Homebrew installs the
CLI/daemon too when needed. Both names are passed because Homebrew trusts only
the fully qualified names it is given from a non-official tap, not their
dependencies; the Cask alone stops with `Refusing to load formula
pepewitch/tap/wisp from untrusted tap`. The app does not bundle or own a child
daemon; Local uses the standard `~/.wisp` profile and Homebrew service. Every
current release — Desktop and the standalone daemon, the latter packaged as a
branded background app under the stable `dev.wisp.daemon` identifier — fails
closed unless Developer ID signing and notarization pass. Two historical
releases predate that gate and are ad-hoc signed instead: Desktop alpha.8, and
standalone daemon releases v0.5.13 and earlier, which were also unbundled. Do not
bypass Gatekeeper for a current artifact that fails verification.

The desktop header scopes the entire UI to one connection. Local is fixed but
can be renamed; `+` adds a saved remote; a remote can be renamed, reconnected,
or removed even while offline. Removal immediately revokes its desktop route
and hides it, then attempts Keychain cleanup. A failure remains visible and is
retried by **Reset desktop data** or the next launch. It does not stop tasks or
delete projects, worktrees, or history on the daemon.

Local Add Project uses the native folder picker. Adding a remote connection
requires a name, URL, and token. After it is saved, Add Project asks for a path
exactly as it exists on the remote daemon's machine. URL and token are
identity/authentication inputs, not networking: trusted HTTPS or an
exact-loopback user-managed tunnel must already make the daemon reachable.
See [`docs/INSTALL-MACOS.md`](../../../docs/INSTALL-MACOS.md) and
[`docs/REMOTE-ACCESS.md`](../../../docs/REMOTE-ACCESS.md).

After Homebrew installation, launch with `open -a Wisp`. Local diagnoses the
standard profile and service and asks before running `wisp init` or starting
the Formula service. A per-app Privacy & Security exception may be needed for
the older ad-hoc alpha.8; current releases must instead pass their Developer ID and
notarization checks. Never disable Gatekeeper globally.

The Desktop **Updates** popover separates the global **Wisp Desktop** release
from the built-in **Local daemon**, regardless of the selected tab. **Check
now** refreshes both rows; it never installs either one. Saved remote daemons
must be updated on their host or through their own browser UI. Desktop
replacement requires **Update Desktop and relaunch**. Alpha.8 cannot self-update,
so bootstrap the current release with:

```sh
brew update
brew upgrade --cask --greedy Pepewitch/tap/wisp-desktop
```

Later Desktop releases can use the native signed updater. Homebrew remains the
repair path with `brew reinstall --cask Pepewitch/tap/wisp-desktop`. An in-app
replacement does not update Homebrew's Caskroom receipt; use `brew update` and
`brew upgrade --cask --greedy Pepewitch/tap/wisp-desktop` when that receipt
needs to catch up to the already-installed app. See
[`docs/DESKTOP-UPDATES.md`](../../../docs/DESKTOP-UPDATES.md). Release evidence
and pending human updater journeys are recorded in
[the qualification ledger](../../../docs/v0.6/QUALIFICATION.md).

Before uninstalling, remove each remote or use **Reset desktop data** if saved
credentials should be deleted. `brew uninstall --cask wisp-desktop` removes
the app but leaves the separate Formula and daemon state installed. Stop and
uninstall `wisp` separately only when its tasks, worktrees, and preserved
`~/.wisp` state have been reviewed.

The daemon URL comes from the `host` and `port` in the active
`WISP_HOME/config.json`; `wisp token` prints the authority. Initializing a new
production home prefers `127.0.0.1:8710` and persists the first free port
through 8799 when needed. Use `wisp init --port <port>` to select a different
first port. Once persisted, Wisp never moves it silently. If the port is
occupied later, inspect the existing listener, then stop that listener or
change config and restart Wisp. Wisp never kills the process holding the port.

Keep development separate from an installed service:

```sh
bun run dev:install-cli
bun run dev
```

The contributor scripts and `wisp-dev` command force process-local
`WISP_HOME=~/.wisp-dev` and initialize port `18710`. Bare `wisp` remains the
production client. For another isolated development home or port, initialize
it once before running:

```sh
WISP_DEV_HOME="$HOME/.wisp-feature" WISP_DEV_PORT=18711 wisp-dev init
WISP_DEV_HOME="$HOME/.wisp-feature" bun run dev
```

Production owns `~/.wisp`; default development owns `~/.wisp-dev`. Sharing a
home also shares the token, database, tasks, worktrees, logs, and port, not just
harmless preferences.

## Files under ~/.wisp (WISP_HOME env relocates)

- `config.json` — daemon config. Wrong-typed values fail at boot with a named
  field, except `harnessDefaults`, which only warns and drops what it cannot
  use (so a config written for another Wisp version never bricks the daemon);
  unknown keys warn. Keys: `instanceId` (a generated, non-secret
  Wisp-home identity), `port` (8710), `host` (127.0.0.1), `token`,
  `webhooks` (URLs POSTed on each done/needs-input/stuck/failed transition,
  not for a turn that background work woke on its own; at-least-once, dedup
  on task_id+seq), `repos` (each entry: `path`, `name`,
  `setupScript`, `archiveScript`, `baseBranch`, `copyFiles` — see
  `wisp project set` in [cli.md](cli.md); `reviewStart`: `"ready"`, the
  default, starts an auto-review round once a head is ready, while CI runs,
  and `"checks"` waits for its checks first — Project settings → Auto-review
  starts; the default is never written), `stuckMinutes` (10),
  `maxConcurrentTasks` (100), `warmHarnessProcesses` (4; idle Claude
  processes kept for their task's next turn, 0 turns it off),
  `turnTranscriptBytes` (25 MB; `logMaxBytes` is
  its legacy alias; a stored `5000000`, the old default every earlier first
  run wrote, follows the current default — pin a budget with any other
  value), `diagnosticEnabled`/`diagnosticMaxBytes`/`diagnosticRetentionDays`
  (diagnostic archive quota and retention — see [cli.md](cli.md)),
  `turnLogRetentionEnabled`/`turnLogMaxBytes`/`turnLogRetentionDays` (archived
  turn-log retention — see [ARCHIVE-CLEANUP.md](../../../docs/ARCHIVE-CLEANUP.md)),
  `autoRenameTasksFromPullRequests` (keep a task's title aligned with its
  linked pull request; default on),
  `setupTimeoutMinutes` (10; also caps an archive script's run), `terminalShell`
  (an optional absolute executable path for embedded login terminals and
  the project setup script),
  `envAllowlist`, `harnessDefaults`, `hiddenModels`, `modelTaskDefaults`, `jevApiKey` (the
  autopilot review judge's key), `factoryApiKey` (droid's Factory key for
  `wisp limits`) — the last two are write-only: set through Settings or
  `PATCH /api/settings`, never read back over the API.
- `instance-id` — the create-exclusive authority mirrored by
  `config.json.instanceId`; it prevents simultaneous legacy migrations from
  minting different identities. Do not edit either value independently.
- `harnessDefaults` example — the default model/effort for new tasks;
  `--model`/`--effort` always win over it:
  `"harnessDefaults": { "claude": { "model": "claude-sonnet-5-5", "reasoningEffort": "medium" } }`
- `hiddenModels` example — model ids the UI keeps OUT of its picker, per
  harness: `"hiddenModels": { "cursor": ["auto", "gpt-5.6-sol"] }`. A view
  filter and nothing more — every id here is still launchable by `--model`,
  `wisp models` still reports it, and a task already running on one keeps its
  model. Edited from Wisp's own Settings (**Models → Manage…**) or the model
  picker's footer, and it is a denylist, so a model a later probe discovers
  shows up on its own. A harness with every model hidden drops out of the
  picker until one is shown again.
- `modelTaskDefaults` example — where the composer starts a new task's
  auto-fix and auto-merge switches, per harness and model:
  `"modelTaskDefaults": { "codex": { "gpt-5.6-luna": { "autoMerge": true } } }`.
  Only overrides are stored: a model not listed starts with neither autopilot
  switch. A key this build does not know is ignored. Edited from the same
  Models manager (the `…` on a model's row; a row says how its model
  differs). The composer still lets you switch them for one task, and
  `wisp new` and the API ignore this setting: they only use what they are
  given explicitly.
- `adapters.json` — declare extra harnesses or override builtin fields (a
  harness is a headless one-shot command plus resume/model/effort templates).
- `suffix-prompts.json` — reusable prompt suffixes, created/edited in the
  browser or desktop composers and appended to the prompt on submit. UI-only
  convenience: the CLI has no flag for it (the API accepts `suffixPromptId` on
  create/send); an agent just writes the full text into the prompt itself.
- `tasks/<id>/attachments/turn-<n>/` — attachment bytes (see images.md);
  `worktrees/` — the task worktrees; `wisp.db` — all state (SQLite);
  `logs/` — bounded primary transcripts for recorder-capable live turns;
  unsupported legacy turns retain the fatal size cap; `diagnostics/` —
  the per-turn diagnostic archives `diagnosticEnabled` governs;
  `attachment-uploads/` — short-lived one-shot attachment uploads, promoted
  into `tasks/` on submission; `model-probes.json` — the last successful
  per-harness model discovery, served immediately while it refreshes (daily;
  a probe that lists no models keeps the previous list, shows why in the
  model picker, and is retried within minutes). The
  autopilot judge's own state (`judge-usage.json`,
  `tasks/<id>/autopilot/<row>/judge.jsonl`) is documented in
  [PR-AUTOPILOT.md](../../../docs/PR-AUTOPILOT.md).

Every harness turn also runs with `WISP_TASK_ID`, `WISP_TASK_SLOT`,
`WISP_WORKTREE`, and `WISP_REPO` set in its environment (a task's terminal
gets the same four), plus `WISP_AGENT_TURN=1`, which only a turn has: `wisp`
run there is recorded in the task audit as that task's agent. Commands an
agent runs from inside its own turn, such as `wisp output add` and
`wisp capture`, take the task from `$WISP_TASK_ID`.

## Models and effort

`wisp models` prints, per harness, the effective model for new tasks
(`--model` > `harnessDefaults` > Wisp default > harness default) and the
models on offer. The Wisp default is the builtin adapter's pick (claude and
droid: `claude-opus-5-5`, codex: `gpt-6.2-sol`, cursor: `grok-4.7-high`). For
droid, codex and cursor it applies only once the daemon's model probe shows
the installed CLI offers that id; until then, and on a CLI without it, the
CLI's own default runs. Claude has no model list to check, so its default is
always sent. To opt out, pin another model in `harnessDefaults`.
That list is the installed CLI's own enumeration where it has one, and the
adapter's pinned selection where it does not — the latter is labelled
`pinned by the adapter`, because it is a subset and other ids the CLI accepts
still work. Builtin harnesses: `droid`, `claude`, `codex`, `cursor`,
`opencode`.

Pass the id `wisp models` prints, not a shortened form of it. A harness CLI
may accept an unknown `--model` and silently run something else: cursor's
Grok 4.6 is `cursor-grok-4.6-high`, and a bare `grok-4.6` is not an id.

`wisp models` reports what the install can RUN; what the UI OFFERS is a
curated subset of it (`hiddenModels` above). cursor's discovery used to filter
its catalog down to `auto`/`composer-*`/`cursor-*` so the picker would not
flood — it no longer does, so every model cursor accepts is now offered and
prunable by taste.

`--effort <level>` sets reasoning effort; unset means the harness picks per
model. Levels per harness:

- droid: none, dynamic, off, minimal, low, medium, high, xhigh, max
- claude: low, medium, high, xhigh, max, ultracode — `ultracode` is xhigh
  plus Claude Code's ultracode mode (a multi-agent workflow on every
  substantive task, at many times the tokens); a model without ultracode
  support, such as Haiku 4.5, runs as if no effort were set
- codex: none, minimal, low, medium, high, xhigh, max, ultra
- cursor: no effort flag — effort is a bracket override on the model id
  (`claude-opus-4-8[effort=high]`), so pass it via `--model`
- opencode: minimal, low, medium, high, xhigh, max — opencode calls these
  model *variants*, and which ones exist depends on the model; ids are
  `provider/model` (e.g. `google/gemini-3.6-flash`)

opencode's model list is whatever YOUR opencode exposes: the providers you
have credentials for, opencode's own Zen gateway (whose free models need no
credential), and any custom `provider` block in `opencode.json` — a local
llama.cpp or Ollama server shows up on its own, no Wisp configuration needed.
Models the catalog marks as unable to call tools or emit text (embeddings,
image/video generation, TTS) are hidden, because they cannot run a coding
turn. Nothing is hidden for being unreachable: a local model whose server is
switched off still appears, so you can pick it and then start the server.
Note that a custom provider id which collides with a known provider (naming
yours `llama`, say) inherits that provider's catalog models too — give it a
unique id if you only want the models you declared.

## The HTTP API (for scripts; the CLI covers normal use)

`wisp token` prints the base URL and bearer token. `GET /api/health` is
unauthenticated. `POST /api/session` accepts `{token}` and answers whether it is
the right one, so the browser's dialog can refuse a wrong token before storing
it; it mints no credential. Every other API route requires
`authorization: Bearer <token>`. After 10 distinct wrong tokens from one
address (bearer, `/api/session` or the terminal handshake), every credential
from that address waits, 1 s at first and doubling to 30 s, answered `429`
with `retry-after`. A client repeating the same wrong token is refused but
never counted. The count lives in memory and resets 15 minutes after the
address's last new wrong token. The web UI is served at `/`.

- `GET /api/health` — liveness
- `GET /api/diagnostics` — what `wisp doctor` asks: this run's `pid`,
  `startedAt` and `uptimeSeconds`, each background loop's last success and
  failure in this run, and the webhook outbox's failing and given-up counts
- `GET /api/capabilities` — authenticated stable instance identity, Wisp build,
  integer API protocol version, and implemented API feature flags. Flags mean
  an API surface exists; runtime readiness such as automatic-update support is
  reported by that surface's own status response.
- `POST /api/session` — verify a token (mints nothing)
- `GET /api/tasks?archived=1` · `POST /api/tasks` (`{repoPath, prompt,
  harness, model?, effort?, mode?, attachments?, suffixPromptId?}`)
- `GET /api/tasks/:id/conversation` — SQLite-only task history. Each turn's
  `source` says who wrote its input when the person did not (`autopilot` with
  its kind, PR and round; `workflow` with its type; `harness` for a harness's
  own notice), and is null for the person's words. Protocol-1
  clients fall back to the legacy Git-aware `GET /api/tasks/:id` when an older
  daemon does not provide this additive route
- `GET /api/tasks/:id?view=summary` — the task row alone, with no turns,
  messages or Git work (`wisp wait` polls it). An older daemon ignores
  `view` and answers the full detail, which carries every field
- `POST /api/tasks/:id/send` (`{message, attachments?, suffixPromptId?,
  when?}`; `when` is `now` or `next-turn`, see the CLI reference) ·
  `…/interrupt` · `…/fresh-session` · `…/push` · `…/archive` (`{force?}`)
- `PATCH|DELETE /api/tasks/:id/messages/:messageId` (edit or cancel a queued
  message) · `POST …/messages/:messageId/send-now` (lift its hold and deliver
  it the way a `now` send does)
- `GET /api/tasks/:id/log?turn=N&offset=B` — pollable log bytes
- `GET /api/tasks/:id/attachments/:turn/:name` — attachment bytes (kept after
  archive; `410` while a purge is pending, or for a legacy archive made before
  attachments were retained)
- `GET /api/tasks/:id/diff` · `GET /api/tasks/:id/diff/summary` (`{files,
  worktreeReason}`: the changed-file count without the diff) ·
  `GET /api/tasks/:id/log/stream` (SSE; with `turn=N` and no `follow`, the
  stream stops at that turn's `turn-end`) · `GET /api/events` (SSE, all task
  transitions)
- `GET /api/tasks/:id/pull-request` (selected task) ·
  `GET /api/pull-requests` (batched live-task overview)
- `POST /api/tasks/:id/probe` (`{command: "context"|"usage"}`) ·
  `GET /api/tasks/:id/skills`
- `POST /api/tasks/:id/compact` — run the harness's own compaction out of band
  (droid/codex; for claude send `/compact` as a dedicated recorded turn);
  `/send` returns 409 while either shape is still compacting
- `GET /api/status` · `GET /api/repos` (each project's `git`: `repo`, or
  `none`/`unborn` for a folder whose tasks can only run in place; `null` when
  the folder is missing) · `POST|DELETE /api/projects` ·
  `POST /api/projects/copy-preview` ·
  `POST /api/projects/git` (`{path}`: "Initialize Git" for a registered
  project with no commit — `git init` when needed, then the folder's current
  files, minus its `.gitignore`, as a first commit; `409` with git's reason
  when it already has a commit, sits inside another repository that has
  none, or the commit fails; `404` for a path that is not a project) ·
  `PUT /api/repos/order` (`{paths}`: every configured project once, by
  absolute path, in the new order; 409 when the list changed meanwhile)
- `POST /api/tasks` without `mode` leaves the choice to Wisp: a worktree,
  or a local task when the project folder has no Git commit. An explicit
  `mode: "worktree"` there is refused with `400`, as is a subtask of a task
  in such a folder
- `POST /api/projects/base-refs` (`{path}`) — start `git fetch origin` for a
  registered project now, so a worktree task created soon after from the web
  or Desktop composer need not wait on it (the composer sends it while a
  prompt is typed; any other create still fetches for itself, after waiting
  out one already running). Answers
  `202` with `{path, state}` without waiting: `state` is `started`, `joined`
  (a fetch was already running) or `recent` (one started in the last 15 s).
  A missing or relative `path` is `400`; a path that is not one of this
  daemon's project paths is `404`, and git never runs there
- `GET /api/projects/skills?project=<path>&harness=<name>` — the harness's own
  skills and custom commands for a project, with no task behind them (the
  create composer's `/` palette). Same body as `GET /api/tasks/:id/skills`. A
  missing or relative `project`, or a missing `harness`, is `400`; a path that
  is not one of this daemon's project paths (configured, or carried by a task
  in its history, like the entries route) and a harness this daemon has not
  loaded are both `404`; a harness that enumerates only from a live session
  answers `409` with its own reason, and one with no discovery strategy
  answers an empty list with `partialNote`.
- `GET /api/projects/entries?project=<path>&dir=<relative>[&q=<text>]` — one
  folder of a registered project for the composer's `@` list: `{project, dir,
  entries: [{name, kind: "dir"|"file"}], truncated, incompleteAfter}`,
  folders first, at most 500 rows (`truncated` when more match); `q` keeps
  names containing it (case-insensitive) before that cap. A folder with more
  than 5,000 entries is read only that far, and says so in `incompleteAfter`
  (otherwise `null`). `.git` and git-ignored entries are left out, by one
  `git check-ignore` in the repository that owns the folder (a submodule's
  own `.gitignore` inside a submodule); a symlink is judged by its own name.
  An absolute `dir`, a `..` or `.git` segment is `400`, a `dir` that resolves
  outside the project or into `.git` is `403`, a path that is not a
  registered project, or a missing folder, is `404`, and a repository whose
  ignore rules git cannot read is `500` (never an unfiltered listing)
- `GET|POST /api/suffix-prompts` ·
  `PATCH|DELETE /api/suffix-prompts/:id`
- `GET /api/harnesses` (capabilities, effort levels, offered models per
  harness) ·
  `GET /api/outbox` (undelivered webhook queue). Delivery backs off from 10 s
  to 15 minutes and gives up on an event after 100 attempts or 24 hours,
  setting its `dead_at`. Redirects are refused, not followed, and a stored or
  logged error names a webhook by its position and origin only, never its
  path, query or userinfo
- `GET|POST /api/update` — daemon update status/action. `GET` with `refresh=1`
  bypasses the release cache for an explicit check. Status reports current and
  latest API protocol versions; latest is `null` when legacy, malformed, or
  unreachable release metadata cannot establish it. `POST` takes
  `{"version": …}` and refuses with `409` and `running: N` while N tasks have
  a running turn the restart would interrupt; add `"force": true` to update
  anyway. `lastAttempt` is the last self-update this home ran (versions,
  times, `installing|installed|failed`, the failure's tail), read from
  `update-last.json` so it survives the restart.
- `GET /api/tasks/:id/terminal` — WebSocket. A bearer handshake attaches
  immediately; a browser handshake (which cannot set a header) upgrades
  unauthenticated, is asked for the token in an `auth_required` frame, and
  attaches only after `{"type":"auth","token":"…"}`. Refused outright from a
  foreign `Origin`
- `GET|POST /api/tasks/:id/terminals` — the task's shell tabs, or open one
  (`?ifEmpty=1` returns the first tab instead when one exists) ·
  `PATCH /api/tasks/:id/terminals/:shell` (`{name}`; `null` resets it) ·
  `DELETE /api/tasks/:id/terminals/:shell` closes the tab and hangs up its
  shell, and `POST …/:shell/restart` replaces it. Both answer 409 with
  `{error, program}` while a program runs in the foreground, unless the
  request adds `?force=1`

Errors are JSON `{error}` with a named reason; 400 = bad request, 409 = state
refusal (archived, turn running, unsaved work), 404 = no such task.
