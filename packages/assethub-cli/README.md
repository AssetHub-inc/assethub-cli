# @assethub/cli

Command line interface for AssetHub.

## Quick setup

Connect Claude Code, Codex and Cursor to AssetHub in one step:

```sh
assethub setup                      # prompts for your API key and workspace
printf '%s' "$KEY" | assethub setup --api-key-stdin --workspace <id> --yes
assethub setup --dry-run            # show every command and file change, change nothing
```

`setup` runs these steps in order, and is safe to run again: each step checks the
current state first and reports it as unchanged, updated, or (with `--dry-run`)
what it would change.

| Step        | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `login`     | Reuses a saved key, or reads one from `--api-key-stdin`, `ASSETHUB_API_KEY` or a prompt.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `workspace` | Uses `--workspace`, the saved selection, or asks you to pick one.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| agents      | Finds Claude Code, Codex and Cursor on this machine (their folder or command), or uses `--agent`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `mcp`       | Registers the `assethub` MCP server in each agent: Claude Code through `claude mcp add-json ... --scope user` (Claude Code owns `~/.claude.json`; when `claude` is not on PATH, for example with only an IDE extension, setup writes the same entry into that file itself), Codex as an `[mcp_servers.assethub]` section in `$CODEX_HOME/config.toml`, Cursor as `mcpServers.assethub` in `~/.cursor/mcp.json`. A file setup writes itself is backed up as `<file>.bak-<timestamp>` first and replaced in one step. If `claude mcp add` fails while replacing an outdated entry, the previous entry is put back. |
| `skills`    | Installs the bundled `assethub` skill under `~/.agents/skills/assethub` and links it into each agent's skill folder, so the agent knows the command sequence, cost rules and recovery steps.                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `app-env`   | macOS: makes `ASSETHUB_API_KEY` visible to apps started from the Dock (see below).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `doctor`    | Runs `doctor --mcp` and prints a checklist (`--json` for machine output).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

Choose agents with `--agent claude-code|codex|cursor` (repeat it, or separate
names with commas; `claude` also works). Run only some steps with
`--only <step,...>` or leave some out with `--skip <step,...>`; `--no-skills` and
`--no-app-env` are short for skipping those. `--project` writes the MCP config
and the skill into the current folder instead of your home folder
(`.mcp.json`, `.codex/config.toml`, `.cursor/mcp.json`, `.agents/skills/assethub`
with relative links), for a repository to share:

```sh
assethub setup --only skills --project   # put the agent guidance in this repository
assethub setup --only mcp,skills         # wire the agents without logging in
assethub doctor --setup                  # report missing or outdated MCP config and skill
```

`assethub doctor --setup` checks the same steps without changing anything and
fails when an agent's MCP entry or the skill is missing or out of date; run
`assethub setup` to fix it. Directories setup did not create are left untouched.
After a CLI upgrade, the next command refreshes the installed skill automatically.
Set `ASSETHUB_CLI_HOME` to redirect these writes, for example in tests.

Installing the npm package does not connect any coding agent, so the CLI offers
its skills in your first commands. Each is asked once per computer, and the
default is no:

- **`assethub`**, the guide bundled with the CLI (commands, cost rules, recovery
  steps). Asked before `auth login`, `auth status`, `workspace list|use` or
  `doctor` runs; needs no login. Add it later with `assethub setup --only skills`.
- **`agent-builder-production`**, a team skill. Asked after `auth login`,
  `auth status`, `workspace use` or `setup` succeeds, only with a saved personal
  login whose selected workspace lists it, so it can come up later when you get
  access. Add it later with `assethub skills use agent-builder-production@latest`.
  It installs instructions only: it does not grant feature access or turn on
  recording or uploads. The instructions include saving a record of the work to
  Agent Builder; have your agent ask you before it uploads anything. After a no
  (Enter counts), `assethub skills pull` leaves this skill out, whether you or
  your agent runs it, in every workspace on this computer; other team skills
  still sync. `assethub skills use` with `@latest` or a revision installs it
  anyway, and from then on it syncs like the others. A no never removes a copy
  you have. Closing the question with Ctrl+C or Ctrl+D is not an answer: you are
  not asked again, and `skills pull` can still install it.

Both go in `~/.agents/skills` and are linked into the agents found on this
computer. Nothing is offered when no agent is found, or when a copy or link of
that name already exists in your home or current folder. `setup --no-skills` (or
`--skip skills`) counts as a no to the first; `setup` with `--only`, `--skip`,
`--no-skills` or `--project` never asks about the second. What was asked,
and a no to the second, is remembered in `~/.assethub/skill-offers.json`. Nothing is asked in CI, pipes or
coding-agent shells, or with `--yes`, `--json`, `--quiet`, `--dry-run` or a
credential on stdin. Set `ASSETHUB_NO_SKILL_OFFER=1` to turn the offers off.

`assethub init` is deprecated: it now runs `setup --only mcp,skills` and prints
the result as JSON, and will be removed in a later version. `--client
claude|codex|both` still works and means the same as `--agent`.

MCP does not need the CLI. Setup is only a shortcut: every agent calls the hosted
`/api/mcp` server directly and read the key from the `ASSETHUB_API_KEY`
environment variable. The Claude Code entry is
`claude mcp add-json assethub '{"type":"http","url":"https://app.assethub.io/api/mcp","headers":{"Authorization":"Bearer ${ASSETHUB_API_KEY}","X-AssetHub-Workspace":"<id>"}}' --scope user`,
so the key is never written to Claude Code's config or passed on a command line,
and removing the CLI does not disconnect MCP. Codex uses `bearer_token_env_var`,
and Cursor `${env:ASSETHUB_API_KEY}`.
Setup never writes the key to a shell profile; run `assethub setup --print-env` to
print the `export ASSETHUB_API_KEY=...` line, and export it in the shell that
starts Claude Code or Codex. The key is redacted
(`ah_…last4`) everywhere else.

## V5 quick start: one character image to an assembled 3D character

V5 Character Assembly is included in the Max plan and above. It turns one
character image into separate parts (head, hair, body, outfit), makes a mesh for
each, and assembles them into one GLB. A run takes about 25–60 minutes.

1. Check that your workspace has it (free). An agent labelled
   `V5 Character Assembly` must be listed; if it is not, the workspace is below Max.

   ```sh
   assethub production agents
   ```

2. Start the run, wait for it and save the GLB. `--part-count few` (Simple, the
   default) holds 1,300 credits; `--part-count default` (Standard) holds 1,700.
   You pay the actual cost when the run settles, never more than the hold.

   ```sh
   assethub production analyze --file ./concept.png --part-extractor v5 --part-count few --wait --download --out-dir ./character
   ```

3. If the wait ends early (exit code 3) or the terminal closes, follow the same
   run again; do not start a new one:

   ```sh
   assethub runs watch <run-id> --timeout-ms 7200000 --download --out-dir ./character
   ```

A workspace below Max is refused before any credit hold; the error's
`details.reason` is `V5_MAX_PLAN_REQUIRED`. More detail, including resume and failure codes, is in
[Character Assembly](#character-assembly-image-to-assembled-3d-character); the
HTTP flow is in the "Starting V5 Character Assembly" section of the v2 API docs.

## Staying up to date

```sh
assethub update --check            # JSON: up_to_date or update_available
assethub update                    # upgrade a global install now; keeps the saved login, overwrites the agent skill
assethub setup --no-auto-update    # turn background updates off (--auto-update turns them on)
```

Auto-update is on by default. Once a day, a detached background process checks
for a newer release and installs it with the package manager that installed the
CLI, the same way `assethub update --yes` does, keeping the saved login. No
command waits for it, and an install never happens inside a running command; the
next command prints one line on stderr (`updated itself from 0.1.36 to 0.1.37`).
stdout stays one JSON object. If the install fails, the CLI keeps the current
version and says so, then keeps announcing the newer release.

It applies only to a global install (not `npx`, a project dependency or a source
checkout) and is off in CI, with `ASSETHUB_NO_AUTO_UPDATE=1` (no install, notice
only) or with `ASSETHUB_NO_UPDATE_CHECK=1` (no check at all). The choice is saved
in `~/.assethub/settings.json`, and `assethub setup` shows it as its `auto-update`
step. The bundled agent skill also asks agents to run `assethub update --check`
at the start of each session.

## API discovery and Workspace Skills

Use `api search [query]` to discover the authenticated server catalog and
`api describe "METHOD /path"` to inspect an exact request contract. `api call`
accepts `--path-json`, `--query-json`, and `--input-json` (inline JSON or `@file`).
Mutations require an explicit stable `--operation-id <uuid>`. Preserve that UUID
and exact inputs; inspect any returned run ID before retrying uncertain work.
The server's workspace, gate, billing, and terminal-result rules still apply.

`skills list|get|learn|update|controls|prepare|proposal|accept` uses the existing
Workspace Skills API. Read `--help` for required revisions and JSON inputs.
For V3.7 Artist Skills or V3.7.1 Building Modules, `production analyze` and new
`parts split` analyses accept
`--skill-mode auto|manual|off` and up to three distinct `--skill-id <id>` values.
Manual selection requires IDs; off rejects them. The server resolves authorized
published skill revisions and keeps Internal gates and actor checks in force.
Existing `parts split --order-id` operations reject skill flags; use
`runs resume` to recover the saved operation with its original selection.

For complete-object graph models, add `--context <canvas-id> --context-version <n>`
to `production analyze` to apply that exact saved Must/Avoid guidance. Both flags
are required together; `--context` also selects the execution canvas and must
match `--canvas` when supplied. Stale revisions and unsupported engines fail
before generation. Guidance does not expand the model's supported part boundaries.

Body-aware graph runs accept `--base-body <mesh-asset-id>`. The server verifies
that the GLB belongs to the selected workspace, renders front/oblique/side/back
references from that exact mesh, and supplies them to preparation and splitting:

```sh
assethub parts split --source-id "$IMAGE_ASSET_ID" --canvas "$CANVAS_ID" \
  --part-extractor 'V3.0.7 Artist Skills' --base-body mesh_42 \
  --skill-mode auto --auto-repair true \
  --skill-planner-model openai/gpt-5.6-luna --wait
```

`--skill-planner-model` changes only workspace Skill selection for that run.
Allowed models are `openai/gpt-5.6-sol`, `openai/gpt-5.6-luna`, and
`anthropic/claude-opus-5.5`; omitting it keeps the current SOL default.

Character assembly Alpha is an explicit option on the existing graph entry:

```sh
assethub production analyze --source-id <owned-image> --canvas <id> \
  --part-extractor 'V3.0.9 Garment Boundaries' --pipeline-depth composition \
  --assembly-policy concept-to-character-v1 \
  --mesh-generation-json '{"modelId":"meshGen.tripo_p2_preview","faceLimit":10000,"params":{"quad":true,"texture":true,"pbr":true,"textureQuality":"standard"}}' \
  --operation-id <uuid>
```

It selects the existing Quick assembly (V3) composer, which returns measured part
pivots for the native review handoff. Explicit incompatible composer selections
are rejected before dispatch; omitted policy preserves existing defaults.
It requires existing Internal graph access and Composer body-first/background
capabilities; a Max plan alone does not grant graph access. The selected policy
is stored with the graph. Existing production and mesh charges apply. Outputs
are reviewable candidates, not approved characters; detailed finishing remains
an explicit follow-up. This option does not add a finishing fee or authorize
paid regeneration. Omit it to preserve the existing production flow. Reuse the
same operation ID after an uncertain response rather than starting another run.

`--mesh-generation-json` supplies one explicit graph mesh provider and its options.
The server applies the existing strict `mesh.generate` model contract before any
graph credit hold; graph-unsupported options are rejected, never silently substituted.
P2 Quad has a maximum faceLimit of 25000. Graph settings do not support
`isLowPoly`, `generateParts`, `ultraMode`, `outputQuality`, or `poseMode`.
The selected settings are frozen for first generation and retries. Omit the
option to preserve the legacy provider defaults. P2 Quad retains original FBX;
the composed GLB is a triangulated preview, not proof of Quad topology.

There is no aggregate credit cap on this graph operation. The production fee,
each part's mesh generation and composition use their existing billing. Choose
`--pipeline-depth parts` without `--assembly-policy` to inspect parts before
authorizing mesh generation. The new settings do not bypass that stopping point.

## Personal API keys

Log in once with a personal key, then select its workspace:

```sh
assethub auth login --api-key-stdin --profile personal
assethub workspace list --query Studio --limit 25
assethub workspace use <workspace-id>
assethub capabilities
assethub mesh list --workspace <other-workspace-id>
```

Login verifies account identity through workspace discovery, including when
`--skip-verify` is supplied. `workspace use` validates access and saves the workspace
in the same profile with the same key. It does not issue keys or change browser
sessions. Pass `--cursor <nextCursor>` for another workspace list page.

CLI 0.1.21 also discovers existing `sk_` keys enabled for personal access by the
server. Run `workspace list --profile <saved-profile>` to discover a saved key
without logging in again. Verified personal identity is saved in that profile;
workspace selection keeps its original key. The `assethub-UUID` format is not
eligible for this discovery. Unregistered workspace keys retain the existing
user-token flow; rejected personal keys never fall back to another identity.

`--workspace` overrides the saved selection for one command, including diagnostics,
MCP discovery, history, and run recovery. Recovery still rejects an operation saved
in another workspace. Personal profiles take precedence over environment API
credentials and origins; explicit `--api-key` uses the supplied key and requires
`--workspace` for scoped API commands. Saved personal credentials cannot be sent
to another origin through `--base-url` alone.

Keys are limited by their workspace and read/write scopes and current account
permissions. Account, member, and API-key administration require user-session
authentication. Existing workspace keys and user-token login remain supported.

## Connection diagnostics and MCP

```sh
assethub --version
assethub doctor --mcp --profile my-workspace
assethub doctor --setup
assethub mcp config --client cursor
assethub mcp config --client codex
```

`doctor` checks API access and the authenticated workspace. `--mcp` also checks
MCP initialization and tool discovery, without invoking any tool or generating
assets. It returns JSON and exit 0 when checks pass, or exit 2 with a diagnostic
and next step when a check fails. The default total timeout is 15 seconds; change
it with `--timeout-ms`. Hosted MCP accepts workspace and personal API keys; personal keys also require
a selected workspace. Account operations use a separate user access token.

`mcp config` outputs a Cursor JSON object or Codex TOML section to merge into
existing user settings. It reads saved profile selection and does not write files
or include your saved API key in the output.
The generated settings read `ASSETHUB_API_KEY` from the AI client's environment.
Use the same key as your CLI profile. Personal profiles include the selected
`X-AssetHub-Workspace` header; `--workspace` overrides it in the generated settings.
For a different API origin, pass
`--base-url https://your-host/prefix` (HTTP is accepted only for localhost).

To write these settings into each agent for you, run `assethub setup` (see
Quick setup above).

Explicit `--profile` uses that profile's key and origin, ahead of environment
variables, including user tokens and workspace MFA proofs. A missing profile fails.
Without an explicit profile, a personal profile or a workspace selected with
`workspace use` takes precedence over environment API credentials; otherwise the environment key
precedes the saved default. `--api-key` and `--base-url` remain
explicit overrides. `auth logout` removes the selected saved profile (or the
saved default); environment credentials remain under your shell’s control.
Diagnostics omit API keys and raw server error bodies.

## Watching an agent session locally

```sh
assethub agent dev                                 # choose a session started in this folder
assethub agent dev --client codex                  # list only Codex sessions (or claude)
assethub agent dev --file <transcript.jsonl>       # name the transcript yourself
assethub agent dev --file <transcript.jsonl> --yes --no-open   # agree up front, only print the link
```

`agent dev` records one Claude Code or Codex session and shows its prompts,
replies, tool calls and failures live in your browser. It needs no AssetHub
login, hooks or MCP setup.

- **It asks first.** It names the one session and what will be copied, and
  records nothing until you agree. Without a terminal it needs both `--file` and
  `--yes`.
- **This command uploads nothing.** Session hooks are separate: if you set them
  up with `assethub hooks`, they can still upload the same session, and
  `agent dev` does not change them.
- **The recording stays on this computer**, in `~/.assethub/agent-dev`, readable
  only by your user account, until you delete it. Recognised secrets are masked
  before anything is saved, but masking cannot catch everything.
- **The page is served on `127.0.0.1` only.** Its link carries a key that works
  while the command runs, so keep it private. The page resumes after a short
  disconnect. After seven unsuccessful retries it asks you to check the terminal
  and reload.

The standalone CLI displays a timeline. A compatible AssetHub workflow editor
can supply a private view of that timeline using the same local server. The
preview never starts a saved production run or grants approval. If the file is
replaced, switches to a different session or stays unavailable, the recorder
pauses. Stop it and choose the intended file again.

Press Ctrl+C to stop. Running it again on the same session continues the
recording. If the session has only just started and its transcript is still
empty, add `--client claude|codex` to `--file`.

## Updating the CLI

```sh
assethub update --check    # report the latest published version; installs nothing
assethub update --dry-run  # print the install command it would run
assethub update            # install the latest version (asks first in a terminal)
assethub update --yes      # install without asking
```

`update` reads the latest `@assethub/cli` version with `npm view` (so your
`.npmrc` registry, auth token and proxy apply; it reads the registry directly
only when npm is unavailable), finds which package manager installed the
running CLI globally (npm, pnpm, yarn, bun or Volta), and runs that manager's
global install pinned to the exact version. Your saved login in
`~/.assethub/config.json` lives outside the package and is never touched, so you
do not log in again. Afterwards it runs the updated `assethub doctor` with the
same `--profile`/`--config` and reports `auth` as `pass`, `fail`, or
`not_configured`; it fails if the `assethub` on your PATH still reports the old
version. It never downgrades. A CLI run through `npx`, installed as a project
dependency, or built from a source checkout is not updated in place; the error
says what to do instead.

## Historical meshes and artifact graphs

Lists are scoped to the selected workspace, including assets created in the UI. Mesh search
includes parts, revisions, and archived meshes, and excludes samples.

```sh
assethub mesh list --query "helmet" --limit 25
assethub mesh get mesh_123
assethub mesh download mesh_123 --out-dir ./meshes
assethub graph list --limit 25
assethub graph show --graph "$GRAPH_ID"
assethub graph export --graph "$GRAPH_ID" --out ./graph.json
# Per-stage wall-clock (count, first start, last completion, sum/max duration)
# from node metadata.timing, grouped by stage:* tag. Export keeps metadata.timing.
assethub graph timeline --graph "$GRAPH_ID"
assethub graph lineage --graph "$GRAPH_ID" --artifact "$NODE_ID" --direction ancestors
```

Pass each `nextCursor` as `--cursor` until it is null; a graph page can be empty
while its cursor advances past duplicates. Graph catalogs include generated and
uploaded graphs. Use `--source upload` to read uploaded snapshots. Graph exports
contain the full saved graph and blob references; they do not download blob bytes.
`--canvas` keeps the existing CLI/API execution history view and cannot be combined
with `--graph`. Mesh IDs returned by search can be passed to `composer run`.

## Agent generation with canvas history

Canvas execution is available to authenticated users with access to the selected workspace. Run `assethub capabilities`
first. Image, mesh, parts split, and production analyze/execute/automation refuse to dispatch if canvas history is unavailable.
The current public API remains compatible with clients that omit `executionContext`.

```sh
assethub image generate --prompt "small stylized robot" --agent my-agent --wait > image.json
CANVAS_ID=$(jq -r '.execution.canvas.id' image.json)
IMAGE_ASSET_ID=$(jq -r '.execution.outputs[0].assetId' image.json)
IMAGE_RUN_ID=$(jq -r '.execution.runId' image.json)
assethub mesh generate --source-id "$IMAGE_ASSET_ID" --canvas "$CANVAS_ID" \
  --derived-from-run "$IMAGE_RUN_ID" --agent my-agent --wait > mesh.json
assethub graph show --canvas "$CANVAS_ID"
assethub runs list --canvas "$CANVAS_ID"
assethub canvas open "$CANVAS_ID"
```

Without `--canvas`, the first generation creates one canvas per real working
directory, API origin and organization. `canvas use <id>` changes the selection.
An inaccessible selected canvas is an error; the CLI does not silently make another.
`canvas open` prints JSON and opens a browser only in a terminal.

Each generation returns `execution` with the canvas URL, run/job IDs, stable output
asset IDs, history status, and credit usage when available. History persists while
all browsers are closed. Uploaded images are promoted to owned durable assets.
Use `--input-json @request.json` for a complete request, or the existing file/stdin/
source flags. A `source create` or `files import` JSON response can be passed to
`--source-json @source.json`; generated asset IDs can be passed to `--source-id`.

The CLI saves each request before dispatch under `~/.assethub/state/operations`
(or `ASSETHUB_CLI_STATE_DIR`). Those files contain inputs, never API keys. Keep the
state directory private. `--operation-id <uuid>` supplies an operation identity;
retries and `runs resume <operation-id>` reuse its identical body and key. A new
candidate needs a new operation ID. `runs watch <run-id>` only reads status.

Internal preview: continue mesh generation and composition on native canvas nodes without uploading
their source images or parts again:

```sh
assethub canvas nodes --canvas 42
assethub mesh generate --canvas 42 --node shape:production --wait
assethub composer run --canvas 42 --node shape:production --wait
```

Use the exact `nodeId` returned by discovery. `--node` resolves saved inputs and
settings on the server and writes results to that node's UI history. Mesh nodes
accept optional `--model-id` and `--params-json` overrides; composition accepts
`--model` and `--mode`. Explicit source/part/reference flags and `--input-json`
cannot accompany `--node`. The existing `--from-node` flag reads Artifact Graph
lineage and does not select a UI node.

For a Production3D node, mesh generation submits its eligible saved child nodes,
skipping parts already complete or generating. Each child has its own receipt.
The batch operation ID is printed before submission and its target list is saved
under `state/node-batches`. Resume a partial batch with `runs resume <operation-id>`
or repeat the command with the same `--operation-id`; this reuses the original
targets and request keys even if the canvas changes. Composer accepts either the
Production3D node or its Part Composer node and reuses the linked parts/reference.
CLI-created graph Productions are discoverable before a browser opens the canvas.
Composer uses its saved Quick, Quick + Agent, Agent only or Turntable setting.
Agent completion returns an editable scene as `needs_review`; it does not export
a new combined mesh until the user reviews and exports it.
Native node actions require the server's `api_canvas_native_nodes` feature gate.

Composer and mesh refinement progress uses fixed public status messages and prints only when the status changes. Worker summaries, reviewer notes and internal errors are excluded from these progress lines. Final JSON receipts depend on the server's public projection; use the current AssetHub service for protected Composer receipts.

stdout contains final JSON; stderr contains progress. Exceptions: `--version` prints the version, and `mcp config` prints the requested configuration. Exit codes are 0 for accepted/
completed, 1 for terminal failure/partial, 2 for input/auth/capability/budget errors,
3 for timeout/history pending/needs review, and 130 for Ctrl-C. Timeout and Ctrl-C
leave server execution running and return known identities.

External agents can evaluate downloaded artifacts with their own tools and store
an assessment without starting another model call:

```sh
assethub evaluations submit --canvas "$CANVAS_ID" --artifact "$IMAGE_ASSET_ID" \
  --report ./evaluation.json --agent my-agent --require-pass
assethub evaluations list --canvas "$CANVAS_ID"
assethub graph lineage --canvas "$CANVAS_ID" --artifact "$IMAGE_ASSET_ID"
assethub graph export --canvas "$CANVAS_ID" --out ./graph.json
```

`evaluation.json` requires the strict report fields `schemaVersion`,
`rubric`, `verdict: pass|fail|needs_review`, `criteria`, `referenceAssetIds`, and
`evidenceAssetIds` for comparable reports. The server records `agent_submission`
and authenticated actor provenance. This never counts as human approval.
`--require-pass` returns 1 for fail and 3 for missing/needs-review verdicts.

For example, an agent that has not inspected the output yet can submit:

```json
{
  "schemaVersion": "assethub.evaluation-submission.v1",
  "rubric": {"id": "asset-quality", "version": "1"},
  "verdict": "needs_review",
  "criteria": [
    {
      "id": "visual-quality",
      "verdict": "needs_review",
      "reason": "Artifact inspection is pending."
    }
  ],
  "referenceAssetIds": [],
  "evidenceAssetIds": []
}
```

Replace the verdict and reason with the actual assessment after inspecting the
artifact; reference and evidence IDs must belong to the authenticated organization.

Existing parts commands use the same canvas and durable operation storage:

```sh
assethub parts split --source-id "$IMAGE_ASSET_ID" --canvas "$CANVAS_ID" --part-extractor V1.5 --wait
# Select only the parts to execute; --all-ready selects all ready tasks.
assethub parts split --source-id "$IMAGE_ASSET_ID" --canvas "$CANVAS_ID" --part-extractor V1.5 --all-ready --wait
# Graph versions run the complete split through one analyze receipt.
assethub production agents
assethub parts split --source-id "$IMAGE_ASSET_ID" --canvas "$CANVAS_ID" --part-extractor V3.6.1 --all-ready --wait
# CLI 0.1.20+: V3.6.5 and Pluffy models; check server availability first.
assethub parts split --source-id "$IMAGE_ASSET_ID" --canvas "$CANVAS_ID" --part-extractor V3.6.5 --all-ready --wait
assethub production analyze --source-id "$IMAGE_ASSET_ID" --canvas "$CANVAS_ID" --part-extractor pluffy --wait
assethub production automation --canvas "$CANVAS_ID" --input-json @batch.json --wait
```

### Character Assembly: image to assembled 3D character

V5 Character Assembly (`--part-extractor v5`) is available to workspaces on the
Max plan or above; any other workspace is refused before a credit hold. A V5 run
holds credits by part count (`--part-count few`, the default, 1,300 credits;
`--part-count default`, 1,700 credits), charges the actual cost of the run when it
settles, never more than the hold, and releases the rest. `--part-count detailed`
is not available yet and is refused before any charge. The HTTP flow and billing
details are in the "Starting V5 Character Assembly" section of the v2 API docs.

```sh
assethub production analyze --file ./concept.png --part-extractor v5 --part-count few \
  --name "My character" --canvas "$CANVAS_ID" --wait --download --out-dir ./character
```

V4 Character Assembly (`--part-extractor v4`) remains Internal. Everything below
applies to both unless it says Internal.

One command runs the whole pipeline (parts, meshes, Blender assembly and review) and
saves the assembled character GLB:

```sh
assethub production analyze --file ./concept.png --part-extractor v4 \
  --name "My character" --canvas "$CANVAS_ID" --wait --download --out-dir ./character
```

A run takes about an hour, so `--wait` defaults to a 2 hour limit for V4
(override with `--timeout-ms`). The run finishes `completed` when the assembly
passes review, and `needs_review` (exit code 3) when it stops with the best
assembly it made; both return that assembly as a mesh output. `failed` means no
assembly was made. Follow a run started without `--wait` with
`runs watch <run-id> --timeout-ms 7200000`.

While a V4 run works, `--wait`, `runs watch` and `runs get` show where it is.
The receipt's `progress` field has the phase, a one-line summary, each part's
state and the Blender assembly rounds, in the words of the canvas Part Composer
card. `--wait` and `runs watch` print a stderr line, with the local time, only
when the run really moves on (a new step, another mesh ready, a part kept with
an issue, the end); part states that come and go do not print:

```text
19:52  run 557d2a58  3/4 Making the parts · 3 of 9 meshes ready
19:58  run 557d2a58  ⚠ kept with an issue: Cropped top · open hem at the lower chest
20:05  run 557d2a58  ✗ FAILED · at 3/4 Making the parts · Blender assembly failed
```

`production batch --wait` prints the same lines per image, named by letter and
file name, and a status table every 5 minutes; see `docs/guides/production-batch.md`.

```sh
assethub runs watch <run-id> --timeout-ms 7200000 --download --out-dir ./character
assethub runs get <run-id>                                   # JSON receipt, progress included
assethub runs get <run-id> --download --out-dir ./character  # save the assembled GLB
```

A finished run keeps its `progress`. A failed one also carries
`error.code: CHARACTER_ASSEMBLY_NOT_ACCEPTED` with the reason it stopped.

Pick a stopped run back up (no new start fee; new generation uses credits) with its run ID; `--wait`
follows the same run until the resumed attempt finishes:

```sh
assethub production resume <run-id> --wait --download --out-dir ./character
```

Available to authenticated users for runs owned by their workspace. V5 requires
its original credit reservation to remain pending; a settled V5 run is rejected
before any graph changes. Resume does not create a new credit reservation.

`runs get <run-id>` then reads it as `running` again, and its result is replaced
by the resumed run's own when it finishes. An order ID still works without
`--wait`. The API
contract is in `docs/api-character-assembly-progress.md`.

### Batch runs: many images, or one image many times

`--part-count few|default|detailed` picks the planner target, including the base body:
Few targets 3–4 groups, Standard (`default`) 5–6, and Detailed 8–12. These are targets,
not exact output guarantees. V5 accepts `few` and `default`; `detailed` is Internal for
now. The flag works on `production analyze`, `production batch`, and new `parts split` /
`parts compare` runs of a Character Assembly agent; other agents and resumed orders are
rejected before dispatch. It sends `assemblyExperiment.partCount` and nothing else. An
explicit JSON `partCount` is also accepted; conflicting JSON and flag values or repeated
flags are rejected before any request.

```sh
assethub production analyze --file ./concept.png --part-extractor v5 --part-count default --wait
```

Internal actors can also use `--body-construction`, `--assembly-experiment <json|@file>`,
`--garment-fit <flag,flag>` and `--whole-guide [--whole-guide-mesh mesh_<id>]` on a
Character Assembly run. Unknown keys are rejected client-side. For any other caller the
API answers 403 `assemblyExperiment is internal-only` when `assemblyExperiment` carries
anything besides `partCount` or `headBodyFirst`, and refuses the other options before any
credit hold. Omitting them leaves the request unchanged.

V4 actors with the mesh-quality rollout (internal and named V4 testers) can choose the
mesh quality and the models the run may use, like the canvas start card. The whole run
uses one quality; fallback never leaves the listed models:

```sh
# low poly, Tripo P2 only (also the default for a gated V4 run)
assethub production analyze --file ./concept.png --part-extractor v4 --mesh-quality low --mesh-model meshGen.tripo_p2_preview --wait
# high poly, Tripo 3.1 or Hunyuan 3.1 (the meshGen. prefix is optional)
assethub production analyze --file ./concept.png --part-extractor v4 --mesh-quality high --mesh-model tripo_3_1 --mesh-model hunyuan31 --wait
```

Low poly models: `meshGen.tripo_p2_preview`, `meshGen.tripo_p1`, `meshGen.meshy_t2`. High poly:
`meshGen.tripo_3_1`, `meshGen.hunyuan31`, `meshGen.meshy_v7_1`, `meshGen.rodin.gen2_5` and others the
canvas offers. The server refuses a model that doesn't fit the quality, and refuses the options
for other agents or actors without the rollout, before any credit hold. Both options work with
`production batch`.

`production batch` starts one `production analyze` per image, and per `--repeat`,
with the same agent and options on one canvas. Use it to run V4 over several
concepts, or to repeat one concept and compare how consistent the results are:

```sh
assethub production batch --file ./harpy.png --file ./satyr.png --repeat 2 \
  --part-extractor v4 --yes --wait --concurrency 2 --download --out-dir ./batch
assethub production batch --files-dir ./concepts --part-extractor v4 --yes
```

- Images: `--file` (repeatable), `--files-dir` (its .png/.jpg/.jpeg/.webp files by
  name), `--source-id` and `--source-url` (repeatable). At most 20 runs per batch.
- More than one run needs `--yes`: each one is a paid run (V4 takes about an hour).
- Without `--canvas`, the batch gets one new canvas. Orders are named
  `<--name> <image> #<repeat>`.
- Every other `production analyze` option applies to each run.
- The command prints the batch `--operation-id` first. Rerun the same command
  with it to resume: started runs are read back, not started or charged again,
  and different inputs under that ID are refused.
- When the workspace is at its active agent-run limit, an image is `deferred`,
  not failed. With `--wait`, it is started once one of the batch's runs finishes.
  Without `--wait`, rerun the command later to start it.
- `--wait` keeps at most `--concurrency` (default 2) of the batch's runs going.
  It prints a stderr line per change and saves each run's outputs under
  `<out-dir>/<image>/run-<repeat>/`.

The JSON output lists every item with its `status` (`dispatched`, `deferred`,
`failed`, `pending`, or the finished run's status), `runId` and receipt. Exit
code 0 means every run started (or, with `--wait`, completed). 3 means some
are deferred, pending or `needs_review`. 1 means one failed. MCP clients get the
same behaviour from the `production_analyze_batch` tool.

`parts split` keeps separate analysis and selected-part execution phases. Each phase
has its own saved operation ID, with the execution linked to the analysis run.
For `V3.6.1` (`V3.6.1 Primary Images First`), `V3.6.3`
(`V3.6.3 Fast Analysis`, CLI 0.1.16+), `V3.6.4`
(`V3.6.4 Fast Analysis`, CLI 0.1.17+), `V3.6.5 Primary Images` and
`Chibi Character (Pluffy) v3.1` (both CLI 0.1.20+), `V3.7 Artist Skills`,
`V3.7.1 Building Modules` (both CLI 0.1.23+/0.1.24+), `V3.0.9 Garment
Boundaries`, and `Humanoid Assembly` (both CLI 0.1.26+), analysis
runs the complete Artifact Graph split. `--all-ready` waits for that one receipt and does not start a
second production execution. Resume an interrupted graph split with
`runs resume <operation-id>`; `--task-id`, `--mission-id`,
`--part-extraction-mode`, and classic `--order-id` continuation are unsupported.
Automation runs the existing complete batch pipeline, including mesh generation;
its `images[]` share the selected canvas. `batch.json` uses the existing automation
request shape, including `agentVersion`, `images` (owned `imageAssetId`, `uploadId`,
or an `imageUrl` to import), `config`, and optional `maxCostCredits`.
An uncertain Trigger acknowledgement remains recoverable as `needs_review` with
pending history; retrying the same operation never silently launches another run.

### One-shot: image to finished asset

`production run --image <file|asset-id>` is the fastest path from a single image to
a finished, composed asset. It is a thin wrapper around `production automation`
(split, mesh generation per part, and — by default — server-side compose, all in
one call) plus waiting, cost estimation and downloads. It never re-runs the manual
split/mesh/compose sequence itself.

```sh
# Estimate cost first; nothing is submitted, nothing is billed.
assethub production run --image ./character.png --estimate

# Run it, wait for every part and the compose stage, download the result.
assethub production run --image ./character.png --wait --download --out-dir ./out/asset

# An existing asset id works the same way as a local file.
assethub production run --image "$IMAGE_ASSET_ID" --canvas "$CANVAS_ID" --wait
```

`--image` auto-detects its argument: an existing local path is uploaded like
`--file`; anything else is treated like `--source-id`. Do not combine `--image`
with `--file`/`--source-id`/other source flags — it already resolves one.

`--compose` controls the compose stage:

- Omitted: automation's own server-side default applies, untouched.
- `--compose none`: disables automation's compose stage (`config.autoCompose:
  false`); the run stops once every part's mesh is generated.
- `--compose v6`: requests an explicit Composer V6 pass via
  top-level `partComposerAgentVersion: "part_composer_v6_auto_assemble"`
  (`config.autoCompose` is left at its default of `true`). A server that has shipped this (assethub-web PR
  #8179) does the V6 compose itself, in the same automation call, pairing
  each part's mesh with its source image automatically. Against an older,
  currently-deployed server (detected by the automation response lacking
  `estimatedCostBreakdown`), the CLI instead reads the batch's own
  `mesh.generate` executions itself, pairs each produced mesh with the part
  image it was generated from, and runs an explicit `composer run` — same
  end result, either way you never pair mesh and image assets by hand.

`--mesh-model <id>` and `--max-parts <n>` (default 24, matching the server's
own conservative constant for this math) only affect `--estimate`'s math (mesh
unit cost x an assumed worst-case part count — the CLI cannot know the real
part count before splitting runs); they do not cap or select anything on the
real run. `--max-cost <credits>` refuses to run at all, before anything is
submitted, once the best-effort estimate exceeds it, and is also sent to the
server as `maxCostCredits` on the real run as a backstop. `--estimate`'s numbers
come only from side-effect-free catalog reads (mesh model credit cost, compose
quotes) shaped like the server's own `split`/`meshGeneration`/`compose`
breakdown; part-extraction/split has no dry-run price today, so that line is
reported as unknown rather than guessed. On a real (non-`--estimate`) run
against a server that has shipped #8179, the printed output additionally
includes the server's own `estimatedTotalCredits`/`estimatedCostBreakdown`
in place of the CLI's own preflight guess.

This depends on assethub-web PR #8179 for the `partComposerAgentVersion` field
and the richer cost breakdown; it is not merged/deployed as of this writing.
The CLI degrades gracefully against the currently-deployed API (see above).

`runs get <run-id> --summary` prints a handful of plain-text lines (status, stage,
credits, output asset, error) instead of the full JSON execution. `runs wait
<run-id>` is `runs watch` under a name that matches a long-running wait; both
accept `--interval-ms`/`--timeout-ms` and retry rate limits the same way every
other poll loop in the CLI does.

The one-shot command's stdout is always a single JSON object (`batchId`,
`estimate`, `batchStatus`, `compose`, `execution`, and `downloads` when
requested) — the same convention every other command in this CLI already
follows. `--json` is accepted for compatibility with that convention but has
no effect, since there is no alternate plain-text mode to opt out of (`runs
get --summary` is the one deliberate exception, and it is opt-in by its own
flag).

`evaluate list` discovers server evaluators. Server evaluation dispatch is currently
unavailable. Graph exports are bounded to 100 runs/evaluations and 1,000 nodes;
truncated exports require `--allow-truncated`. Other commands, including production run/intervene, rig and retopology,
retain their existing API behavior and do not yet create these receipts.
`autopilot --demo` is an experimental demo requiring the AssetHub monorepo and its unpublished development dependency `@assethub/autopilot-core`. Standalone project workflow commands do not require or install it. Autonomous budgeted improvement is a later stage.

## Trajectory memory

Internal-only. `memorize` captures a canvas as a reusable recipe; `replay`
re-runs a memory's recipe onto a new image.

```sh
# Whole canvas, or just the shapes you name (max 256 tldraw shape ids).
assethub memory memorize --canvas "$CANVAS_ID" --wait
assethub memory memorize --canvas "$CANVAS_ID" --nodes shape:a,shape:b --wait

# Replay one memory onto a registered asset.
assethub memory replay "<graphId>:<nodeId>" --source ast_x --wait
```

`--source` must be an asset your workspace owns — an `outputs[].assetId` from an
earlier job, or a generation `resourceId`. A `url` is refused with 400
`UNSUPPORTED_SOURCE`, because a replay needs a registered image rather than a
link; bring a remote one in with `files import` first.

`memorize` reserves credit for up to 100 trajectory summaries and settles the
number actually indexed. If a selection has more than 100 candidates, none are
automatically indexed; use `--nodes` to select a smaller history. Check
`job.indexKnown` and `job.trajectoriesIndexed` after completion: saving a graph
alone does not make its recipes searchable. `--canvas` takes a positive integer.
Personal-key commands use the selected profile workspace or `--workspace`.
The replay walk itself meters per step through each model's own consume plan as
it runs, so a replay costs the sum of its executable steps and there is no
route-level hold.

Three behaviours worth knowing before scripting against it:

- **A replay that fails is a finished run.** `status` is the walk's verdict, not
  the state of the machinery — a walk whose every step failed reports `failed`
  having completed normally. Read `steps[]` for what actually happened;
  `skipped` and `blocked` are steps the recipe could not run.
- **A match with no prepared memory is a result, not an error.** It means the
  organization has curated nothing. Exit 0, empty result.
- **A canvas you do not own answers 404, not 403** — the same answer a canvas
  that does not exist gets. That is deliberate: canvas ids are sequential enough
  that a distinguishable 403 would let a caller learn which ones exist. Both
  exit 2 with the server's message, and the CLI does not tell them apart.

Exit codes follow the usual convention: `0` completed, `1` terminal failure,
`2` input/auth/capability, `3` timeout or still pending when `--wait` gave up.

## Canvas export (artifact-graph zips)

Internal-only. Export an organization's workflow canvases as `ag.graph-folder.v1`
zips — the same exporter the dev dashboard's canvas-export panel drives, without
a browser. A non-internal key gets 404 from every call here, printed as-is with
exit 2.

```sh
# Find the org by name or by a member's email, then list its workflow canvases.
assethub org search acme
assethub org canvases --org "$ORG_ID"

# Queue exports (chunked into POSTs of 50), wait for every job, download the zips.
assethub graph export-canvas --org "$ORG_ID" --canvas 30917,30918 --wait --out-dir ./exports
```

Without `--wait` the command prints the queued `jobs` and returns. With it, every
job is polled every 5 seconds until `ready` or `failed` (default `--timeout`
1800 s), each ready zip is streamed to `<out-dir>/<projectId>-rev<rev>.zip` with
its `sha256` and `bytes` recorded, and the output is
`{jobs, omitted, downloaded, failed}` (the signed archive URLs are never printed
— the zip is on disk). A canvas that already has an export in flight is answered
with that job rather than a second one.
Exit codes: 0 success, 1 a job failed, a download failed, or a requested id was
`omitted` (not a workflow canvas owned by `--org` — the API drops it and the
command names it rather than reporting a partial batch as success), 2 caller
error, 3 `--wait` timed out (the partial job list is still printed).

## Storyboard project workflow

These API-key commands work from the standalone CLI. Canvas/context commands use
`api_canvas_execution`; native moodboards additionally require an internal actor
with `moodboard_style_reference_enabled`. Select a key belonging to the intended
workspace before uploading source material. API keys are never part of context.

```sh
# No API key is needed for local extraction. Optional dependencies are reported.
assethub project ingest ./client-sources --out-dir ./extracted --exclude-dir generated
assethub canvas create --name "Storyboard scene study" > canvas.json
CANVAS_ID=$(jq -r .id canvas.json)
assethub canvas import --canvas "$CANVAS_ID" --file ./extracted/storyboard.png > storyboard.json
assethub canvas import --canvas "$CANVAS_ID" --file ./character-face.png > character.json
assethub canvas import --canvas "$CANVAS_ID" --file ./primary-style.png > style.json

# Supply prompt + source text + imageAssetIds in analysis-request.json.
# Keep facts, uncertain identities and proposed backgrounds separate.
assethub language vision --input-json @analysis-request.json \
  --operation-id 61e3a99c-30b7-4f41-8d57-2789ccdc7c92 --out analysis.json

# Prepare context.json from the inspected source facts and analysis.
assethub canvas context put --canvas "$CANVAS_ID" --file ./context.json --if-version 0
assethub canvas context get --canvas "$CANVAS_ID" --out ./recovered-context.json
assethub moodboard create --input-json @moodboard.json > board.json
BOARD_ID=$(jq -r .id board.json)
assethub moodboard analyze "$BOARD_ID" --wait > revision.json
REVISION_ID=$(jq -r .id revision.json)
assethub image generate --canvas "$CANVAS_ID" --context "$CANVAS_ID" \
  --moodboard-revision "$REVISION_ID" --prompt "Reconstruct this storyboard as a 3D scene" \
  --wait --download --out-dir ./generated > generated.json
SOURCE_ID=$(jq -r .assetId storyboard.json)
OUTPUT_ID=$(jq -r '.execution.outputs[0].assetId' generated.json)
assethub canvas compare --canvas "$CANVAS_ID" --source-id "$SOURCE_ID" \
  --asset-id "$OUTPUT_ID" --out ./comparison.html
assethub evaluations submit --canvas "$CANVAS_ID" --artifact "$OUTPUT_ID" \
  --report ./review.json --agent my-agent
```

`project ingest` extracts PDF text/pages, workbook cells and embedded images,
representative video frames, and image/text sources. It writes `summary.json`,
`text.md` and `images.json` with source paths, hashes and extraction metadata.
Dependencies (Poppler, ffmpeg and Python 3) are detected, never installed. Partial
extraction exits 3 and reports missing dependencies; filenames do not establish
whether a picture is a storyboard or a 3D reference. Original files stay unchanged.

A context document is an extensible JSON object:

```json
{
  "schemaVersion": 1,
  "title": "EP013 s150",
  "instructions": {
    "must": ["Preserve the original character face and pose"],
    "avoid": ["Generic replacement characters"]
  },
  "sources": [
    {
      "key": "storyboard",
      "remoteAssetId": "<owned-image-uuid>",
      "generationUse": "required"
    }
  ],
  "generationPlan": {"requiredSourceKeys": ["storyboard"]},
  "sourceFacts": [
    "Facts established by the original storyboard and story text"
  ],
  "inferences": [
    {"proposal": "Background inferred from story", "status": "proposed"}
  ],
  "reviewState": {"status": "awaiting_creator_review"}
}
```

`context get --out` writes the document for editing and reuse; stdout contains its
version/hash envelope. Updating changed content requires `--if-version N` from the
last read. Image generation pins the current version by default; `--context-version`
and repeated `--context-source` explicitly select a version and source keys. Required
references, labelled instructions and source facts are added by the server, and their
IDs/version/hash are recorded on the run. Retry an uncertain generation with
`runs resume <operation-id>` to preserve the original pinned inputs.

`moodboard.json` contains `name`, `assetIds` (maximum 12),
`representativeAssetIds` (maximum 3, all included in assetIds), and optional
`userNote`. `update <board-id> --input-json @file` creates a new immutable revision;
`get`, `list`, and `archive` manage existing boards. Analysis uses the existing
8-credit vision plan for a new attempt, resumes an active job, and reuses a ready
revision. The combined generation limit is **6 content and style images**: five identity/storyboard references leave room
for one style representative.

Image import persists upload identity before registration and recovers the same
asset after an uncertain response; `--upload-id` resumes a known completed upload.
Identical moodboard creation input uses the same operation identity; supply a fresh
`--operation-id` when intentionally creating another identical board. Language
commands require a UUID operation ID: reuse it with the same input after a timeout.

Comparisons are portable HTML with embedded image bytes and a SHA-256 provenance
sidecar. They remain `awaiting_creator_review`; an agent evaluation is not creator
approval. Native project assets and generation history are saved in AssetHub.
`canvas layout` appends native image nodes and source/output edges through the
authoritative canvas room (Internal rollout). It preserves matching existing nodes
and rejects identity collisions. `canvas import` alone preserves an asset without
changing layout. Use the owned asset IDs returned by import or generation, including `image_...` IDs.
For example, create `layout.json` with those IDs:

```json
{
  "images": [
    {
      "assetId": "<storyboard-asset-id>",
      "role": "source",
      "x": 0,
      "y": 0,
      "name": "Original storyboard"
    },
    {
      "assetId": "<generated-asset-id>",
      "role": "output",
      "x": 600,
      "y": 0,
      "name": "Generated candidate — review pending"
    }
  ],
  "connections": [
    {
      "sourceAssetId": "<storyboard-asset-id>",
      "targetAssetId": "<generated-asset-id>"
    }
  ]
}
```

```sh
assethub canvas layout --canvas "$CANVAS_ID" --input-json @layout.json
```

Legacy `workspace --internal` commands and the experimental autopilot demo are
not available in the standalone distribution. Use the authenticated public
`canvas`, `moodboard`, and `canvas context` commands described above.

```sh
export ASSETHUB_API_KEY=ah_live_xxx

assethub models list
assethub files import https://example.com/input.png --media-type image
assethub source create --file ./input.png --media-type image
assethub image generate --prompt "stylized prop concept" --wait
assethub mesh generate --file ./input.png --wait
assethub jobs watch job_123 --download --out-dir ./out/job
assethub parts split --file ./input.png --part-extractor "V1.5" --wait --all-ready --download --out-dir ./out/parts
assethub parts compare --file ./input.png --preprocess-prompt "clean white background, centered product photo" --part-extractor "V1.5" --wait --all-ready
assethub runs upload ./out/pluffy-run-2026-07-30 --dry-run
```

### Check available credits before submitting work

```sh
assethub models list --domain meshGen --estimate
assethub models get <model-id> --estimate
assethub production run --image ./character.png --estimate
```

Estimates read the selected workspace's spendable credits after holds. The model
comparison uses one default unit. Request options, quantity and plan restrictions
still apply. The production comparison is partial and excludes splitting and any
automatic composition. A null comparison means a price or reliable balance is
unavailable. No estimate reserves credits or authorizes a purchase.

On `INSUFFICIENT_CREDITS`, check `error.details.shortfallCredits` if provided.
`estimatedCostCredits` is a batch estimate. `requiredCredits` is a step requirement.
Pending holds may settle. Check the same workspace and any existing run before
continuing. Keep the original operation ID for recovery.

### Uploading a local artifact-graph run

```sh
# Validate the run folder without sending anything.
assethub runs upload ./out/pluffy-run-2026-07-30 --dry-run

# Upload it. Blobs go first, one at a time, then the snapshot.
assethub runs upload ./out/pluffy-run-2026-07-30 --tag pluffy --description "V3 humanoid"
```

`<path>` is an `ag.graph-folder.v1` folder — the directory holding
`manifest.json`, `nodes.jsonl`, `edges.jsonl` and `blobs/`. The wire format is
`ag.registry.v1`, the same document the artifact-graph registry accepts, so one
folder can be published to either destination without conversion.

- `--dry-run` runs every local check and prints what _would_ be sent. A folder
  whose manifest no longer matches its own `nodes.jsonl`, whose blob table
  disagrees with the graph, or which exceeds the per-request size ceilings is
  rejected here rather than halfway through an upload.
- Uploads are resumable. Each blob is checked against the server before it is
  sent, and blob storage is content-addressed, so re-running the identical
  command after a failure sends only what is still missing.
- `--graph-id` / `--stream-id` / `--rev` override the identity derived from the
  folder name and `manifest.source`. Re-uploading the same revision with
  different content is refused; bump `--rev` to publish a new revision.
- `--skip-register` skips the graph-registration call for a graph that already
  exists.
- Requires an internal account whose org has the Production Control
  entitlement; other keys get "cannot upload runs to Production Control".

Configuration:

- `ASSETHUB_API_KEY`: optional when a profile was saved with `auth login`.
- `ASSETHUB_API_BASE_URL`: optional, defaults to `https://app.assethub.io`.
- `ASSETHUB_CLI_CONFIG`: optional auth config path.

Browser login (interactive terminal, rolling out gradually):

```sh
assethub auth login               # opens AssetHub; approve a workspace in the browser
assethub auth login --no-browser  # prints the URL to open on this machine instead
```

Approving mints a workspace API key named `AssetHub CLI on <host> (<date>)` (revocable in the
workspace API key list) and saves it exactly like `--api-key-stdin`. Only workspace admins can
approve, and workspace MFA applies. If your account does not have browser login yet, the
AssetHub page says so: press Ctrl+C, create a workspace API key in Settings > API keys, and run
`assethub auth login --api-key-stdin` (paste the key and press Enter).

Agent-friendly login:

```sh
printf '%s' "$ASSETHUB_API_KEY" | assethub auth login --api-key-stdin
assethub image generate --prompt "small stylized game asset chest" --wait --download --out-dir ./out/image
assethub mesh generate --source-url https://example.com/input.png --wait --download --out-dir ./out/mesh
cat ./character.png | assethub parts split --stdin --file-name character.png --part-extractor "V1.5" --wait --all-ready --download --out-dir ./out/parts
base64 -i ./character.png | assethub parts split --stdin-base64 --file-name character.png --content-type image/png --part-extractor "V1.5" --wait --all-ready
printf '{"image_url":{"url":"data:image/png;base64,..."}}' | assethub parts split --stdin-json --part-extractor "V1.5" --wait --all-ready
assethub parts split --clipboard --file-name character.png --part-extractor "V1.5" --wait --all-ready
cat ./character.png | assethub parts compare --stdin --file-name character.png --preprocess-prompt "clean white background" --part-extractor "V1.5" --wait --all-ready
```

Agent-oriented input:

- `--file <path>` uploads a local image or mesh through the public file API.
- `--stdin --file-name <name>` accepts raw piped bytes. Give a file name with
  an extension when possible.
- `--stdin-base64 --file-name <name> --content-type <type>` accepts raw base64
  from stdin. It also accepts a full `data:*;base64,...` value.
- `--stdin-data-uri` accepts a data URI from stdin.
- `--stdin-json` accepts common agent payload shapes from stdin, including
  OpenAI-style `{"image_url":{"url":"..."}}`, Anthropic-style
  `{"source":{"type":"base64","media_type":"image/png","data":"..."}}`,
  `resourceId`, `fileRef`, `dataUri`, `base64`, `url`, and local `path`.
- `--source-json <json|@file|@->` parses the same JSON shapes from an argument,
  a file, or stdin.
- `--data-uri <uri>` accepts `data:image/png;base64,...` style inputs and uploads
  them before running the target command.
- `--clipboard` reads an image from the macOS clipboard for image inputs. It
  uses `pngpaste` when available and falls back to the system clipboard bridge.
- `--source-url`, `--source-id`/`--source-resource-id`, and `--file-ref-json`
  can be reused across image, mesh, and part extraction commands where the API
  supports them.

For Codex or other AI agents, the important contract is: if the runtime can
expose the attachment as bytes, base64, a data URI, a local path, an
OpenAI/Anthropic-style JSON object, or a URL, the CLI can consume it directly.
It does not require writing a temporary file first.

Agent-oriented output:

- stdout is one final JSON object.
- polling progress goes to stderr.
- `--download --out-dir <dir>` recursively downloads public artifact URLs from
  job or production status payloads and writes a `manifest.json`.

`assethub parts compare` runs the normal part split first. When
`--preprocess-prompt <text>` is provided, it then uses the Nano Banana image
model to generate a preprocessed image, waits for that image job to finish, and
runs a second split on the generated image. The final JSON contains `direct`
and `preprocessed` sections so agents can compare both outputs. If
preprocessing fails, the direct result is still printed with
`preprocessed.ok: false`; pass `--fail-on-preprocess-error` when a non-zero exit
is preferred. Use `--all-ready` rather than explicit `--task-id` values when
preprocessing is enabled, because the generated-image split creates a separate
production order.

Image generation uses the `v2` endpoint with mandatory canvas history.
`--api-version v1` is rejected; run `assethub capabilities` to check availability.

Part extraction uses the same names shown in the AssetHub product: `V1.5`,
`V2.0 alpha`, `V2.1 alpha`, and the graph aliases `V3.6.1`
(`V3.6.1 Primary Images First`), `V3.6.3` (`V3.6.3 Fast Analysis`),
`V3.6.4` (`V3.6.4 Fast Analysis`), `V3.6.5` (`V3.6.5 Primary Images`),
and `pluffy` (`Chibi Character (Pluffy) v3.1`). CLI 0.1.20 adds the latter two;
`3.6.5`, `pluffy v3.1`, and `pluffy 3.1` are also accepted aliases.
`V3.7 Artist Skills` (`v3.7`; also known as `V3.0.7 Artist Skills`) and
`V3.7.1 Building Modules` (`v3.7.1`; also known as `V3.0.8 Building Modules`)
support `--skill-mode`. `V3.0.9 Garment Boundaries` (`v3.0.9`) and
`Humanoid Assembly` (`humanoid-assembly`, `humanoid_assembly_auto`; CLI 0.1.26+)
are additional graph extractors; which extractors your account can run is
decided by the server; use the exact quoted public name or one of its aliases with
`--part-extractor`.
Run `production agents` to check availability and `supportedOnGraphEndpoint`
before selecting a graph version. These aliases do not change the V1.5 default
or grant access to Internal models; the server still authorizes the account.
Retired names are no longer accepted by the CLI.
Internal agent IDs are intentionally not part of the CLI interface.

The CLI only uses AssetHub's public API surface and is designed so this package
can be published independently from the private application monorepo.

## Workspaces and existing parts

Workspace management uses a user access token, separately from workspace API keys.
Pass the token through standard input; never include it in command arguments.

```sh
assethub auth login --access-token-stdin
assethub workspace list
assethub workspace create --name "Character concepts"
assethub workspace use <workspace-id>
assethub canvas list
assethub canvas use <canvas-id>
assethub composer models
assethub composer run --part <mesh-id> --part <mesh-id> --reference <image-id> --wait
# Composer V6 (auto-assemble) requires each part's reference image; attach it
# with `<mesh-id>:<part-image-asset-id>` (the image that mesh was generated
# from) when the mesh has no other lineage the run can resolve it from.
assethub composer run --part <mesh-id>:<part-image-id> --part <mesh-id>:<part-image-id> \
  --reference <image-id> --model part_composer_v6_auto_assemble --wait
assethub composer run --from-run <run-id> --transforms-json @transforms.json --wait
assethub composer refine --list-modes
assethub composer refine --from-run <run-id> --instruction "align the feet" \
  --mode placement --max-rounds 2 --wait --download --out-dir ./refined
```

Selection reuses a valid API key for that workspace or creates one when permitted.
Membership, API key creation permissions, and workspace MFA still apply. Complete
required MFA in AssetHub and provide its signed proof through
`ASSETHUB_WORKSPACE_MFA` during user login to save it with the profile. Renew an
expired proof by logging in again. Explicit `--profile` uses its saved proof and
ignores environment credentials; an explicit `--api-key` can supply the workspace
key. Generation uses normal workspace credits.

`composer run --model V5.2 --base-body <body-mesh-id> --part <garment-mesh-id> --reference <image-id>` selects internal Staged garment fit (`part_composer_v5_2_staged_fit`). The body is included in `parts` automatically. It preserves the body, runs proportion, pose and clearance reviews, and returns `needs_review`. Its default wait limit is 45 minutes.

`composer run --model V5.3` selects internal V5.3 Staged Fit+ (`part_composer_v5_3_staged_fit`): the V5.2 staged fit plus recovery, turntable consistency and modular fit repair. It takes the same `--base-body`/`--part` flags as V5.2 and is advertised only to gated users.

`composer run --model V6` selects Auto assemble (`part_composer_v6_auto_assemble`).

`composer run --model V8 --whole-guide [--whole-guide-mesh <mesh-id>]` opts V8 into the internal whole-guide option. V5.3 enables the same stage by default only when the internal gate passes; `--whole-guide-mesh <mesh-id>` selects an owned GLB guide. Both models accept `wholeGuide` through `--input-json`; other models reject it. The source/body/UV guards and saved-delivery checks must pass before the corrected result replaces the predecessor.
`composer run --model V5.1` runs Skill assembly: the CLI sends it as a codex
`mesh.refine` with `skillAssembly: "assemble-character"` because the server runs
the bundled Character Assembly skill in the Blender sandbox, not as a compose
model. It uses identity starting transforms unless you pass `--transforms-json`,
accepts only Agents API `--agent-model` values and an optional
`--reasoning low|medium|high`. `composer refine --from-run <run-id> --skill-assembly`
does the same from a finished compose run's placement. Both models follow their
release gates. Without `--timeout-ms`, `--wait` allows 95 minutes for V6 and 125
minutes for V5.1.

`composer run --optimize off|light|medium|heavy` is the Part Composer node's
Optimize output preset. Assembly always works on its own shrunk parts; the final
bake uses the original full-resolution meshes and then keeps ~75% (`light`),
~50% (`medium`) or ~25% (`heavy`) of the geometry with WebP textures, or all of
it (`off`, also clearing a ratio saved on a `--from-run` or `--input-json`
input). It is refused with a base body and with `--node`, where the node's own
Optimize output setting applies.

`composer refine --from-run` accepts a `mesh.compose` or prior `mesh.refine` run
and uses that receipt's final `composition.transforms` and any replacement
`composition.parts` on the same canvas, preserving `parentRunId` lineage. If the
receipt has no actual transforms, provide `--transforms-json`; the CLI refuses to
silently restart from the original requested input. New requests can use
`--input-json` or `--part`/`--reference` with `--transforms-json`. Mode availability
and each mode's `--max-rounds` policy come from `composer refine --list-modes`.
Incomplete native results remain `needs_review` and return exit code 3, so inspect
the execution and its new geometry asset IDs before continuing.

Native refinement `completed` or `reviewed` means execution finished; it is not
creator approval. Read `execution.refinement.report` and inspect the actual
`execution.composition` and downloaded meshes. Structured unresolved issues or
incomplete refinement can return `needs_review` (exit 3). Review narrative issues
even on completed runs, using overlays and oblique/side views before claiming
visual improvement.

Existing Production outputs can be inspected and downloaded without regenerating:

```sh
assethub production status <order-id> --download --out-dir ./existing-assets
assethub graph export --canvas <canvas-id> --out ./graph.json
assethub graph lineage --canvas <canvas-id> --artifact <asset-id> --direction ancestors
```

Graph commands with `--canvas` cover recorded CLI/API executions and evaluations.
A canvas with only older UI activity can return an empty graph. Use `graph list`
and `graph show --graph <id>` for historical graphs, or `mesh list` to search
the workspace mesh library.

## Inspect available MCP operations

```sh
assethub mcp tools --profile my-workspace
assethub mcp tools image_generate --profile my-workspace
```

The first command returns a compact list of tools and their action annotations.
The second returns the live description and input schema for one tool, including
required fields. Both use the selected profile and the same bounded checks as
`doctor --mcp`; they do not invoke tools or spend credits. Discover names first
because server capabilities can change.

### Team members

Use a **user access token** with `auth login --access-token-stdin`. A workspace
API key cannot invite people or change membership. Commands use the selected
workspace; `--workspace <id>` explicitly selects a target without changing your
saved selection. Membership reads require team membership; changes require admin
permission. The target workspace's MFA and IP restrictions apply.

```sh
assethub workspace members --workspace <workspace-id>
assethub workspace invite --workspace <workspace-id> --email colleague@example.com
assethub workspace set-role <user-id> --role admin --workspace <workspace-id>
assethub workspace remove-member <user-id> --workspace <workspace-id>
```

Invite defaults to `user`; use `--role admin` deliberately. Invitations grant
membership and send email. An existing member returns `already_member`, preserving
their role and avoiding another email. Use `workspace invite --email ... --resend`
only to explicitly resend or recover failed delivery. If a request is interrupted,
check `workspace members` first. Removal revokes workspace membership, not the
user's account. The final admin cannot be demoted or removed.

For MCP account operations, add a separate server using:

```sh
assethub mcp config --client codex --account
assethub mcp config --client cursor --account
assethub mcp tools --account --profile <user-profile>
```

The generated configuration references `ASSETHUB_ACCESS_TOKEN` and
`ASSETHUB_WORKSPACE_MFA_COOKIE` without printing credentials. Set the latter to
`ah_workspace_mfa=<signed-cookie-value>` from the same verified browser session
(or an empty string if workspace MFA is not required). Pass these environment
variables to your MCP client and reconnect. This server uses
`https://app.assethub.io/api/workspaces/mcp` and exposes `workspace_list`,
`workspace_members_list`, `workspace_member_invite`, `workspace_member_set_role`,
and `workspace_member_remove`. Keep the existing API-key MCP server for generation.

## Download a canvas handoff

```sh
assethub canvas download --canvas 42 --out-dir ./client-handoff
assethub canvas download --canvas 42 --mesh mesh_123 --out-dir ./mesh-handoff
```

This staged feature uses the selected workspace API key. A canvas invitation does
not grant API-key or workspace access. Use an empty output directory. The bundle
contains image files, final mesh files, `manifest.json`, `index.html`, and
`history.md`. Open `index.html` locally to review images and recorded steps.

The export follows the actual recorded mesh inputs and image-edit ancestors,
including intermediate assets removed from the canvas. Current canvas connections
are not generation evidence. UI `mesh_generation` / `projected_image_gen`, API
execution receipts, and associated Production / Artifact Graph records are read
without dispatching new work. Prompts and models appear when recorded. Missing
or ambiguous history is reported explicitly; this is the available recorded
history, not a reconstruction of unrecorded editing gestures.

Downloads stream to temporary files and are renamed only after completion. The
manifest records local paths, byte counts and SHA-256 hashes; signed URL tokens
and API credentials are not saved. Download failures retain the successful files
and manifest and exit 1. Truncated exports exit 3. Individual files are limited to
1 GiB, and bounded server traversal reports any omitted history. History warnings
can remain even when all available files download successfully.

### Internal product model routing

Requires CLI 0.1.56+ and an actor admitted by `ai_model_routing_enabled`.
This configuration is **shared across eligible Internal actors**, not scoped to
one workspace. `--base-url` selects the API environment (production by default).
It changes new operations only; active operations retain their frozen model pins.
The public gate-off path retains its existing defaults.

```sh
# Read the production roles, live provider catalog, presets and revision.
assethub models routing --base-url https://app.assethub.io > routing-before.json
# Preview the exact revision-checked payload, without writing or generating.
assethub models apply --preset deepseek --dry-run
# One command adopts the server-owned DeepSeek editor / Gemini 4 judge preset.
assethub models apply --preset deepseek
# Change one role while preserving every other selection.
assethub models set composer_v53_editor openai/gpt-6-astra
# Set the image default independently from text presets.
assethub models set image_default google/gemini-nano-banana-2.1
# Return this role to its existing product default.
assethub models set composer_v53_editor default
# Restore the immediately previous profile, or clear all routing overrides.
assethub models rollback
assethub models apply --preset legacy
```

The server's `image_default` role selects the default for new generic image
operations. Text presets preserve this independent role. Omit `--model-id` on
`image generate` or `--preprocess-model-id` on `parts compare` to use the server
default; explicit flags and JSON model selections remain pinned.

Apply and rollback use server compare-and-swap. A conflict is reported once;
read the current configuration and decide again. An unchanged convenience
selection does not write or replace rollback history. `rollback` restores one
previous profile, not an arbitrary deployment history. Every actual intervening
edit changes that previous profile. Keep `routing-before.json` when doing several
edits. To restore that saved profile explicitly with a fresh revision:

```sh
assethub models routing > routing-current.json
jq -n --slurpfile before routing-before.json --slurpfile current routing-current.json \
  '{expectedRevision:$current[0].state.revision,models:$before[0].state.models}' > restore.json
assethub models apply --input-json @restore.json
```

Model IDs, role capabilities and presets come from the server; no model list is
bundled into the CLI. `models routing` also returns native two-arm credit totals.
`--dry-run` previews an apply/set/rollback payload; server capability validation
occurs on actual apply. Config changes do not run or charge a generation. The shared SDK can wait and
reissue a pre-admission HTTP 429 up to five times (at most six wire attempts);
this does not replay accepted provider work. An
uncertain write is not retried: read `models routing` and reconcile its revision
and model map before another mutation. Readback sees committed configuration;
worker process caches can take up to five seconds to adopt it for new operations.

For development and CI, save a comparison UUID in the input file **before**
submitting it. Pin the same prompt, original owned image asset IDs, baseline
model and candidate model; retain that file and every receipt, including failure.
An input file has this shape (replace placeholders before submission):

```json
{
  "id": "<persisted UUID>",
  "role": "analysis",
  "baselineModel": "openai/gpt-6-astra",
  "candidateModel": "deepseek/deepseek-v4.1-flash-1017",
  "prompt": "Describe the visible body and clothing ownership faithfully.",
  "imageAssetIds": ["<owned immutable original image asset ID>"],
  "maxTokens": 8192
}
```

```sh
assethub models compare --input-json @comparison.json > comparison-receipt.json
# After interruption, read the original receipt without another submission.
assethub models comparison <comparison-id> > comparison-recovered.json
# If reconciliation requires it, explicitly resubmit the IDENTICAL saved input.
assethub models compare --input-json @comparison.json
```

Both comparison commands exit **0** only when both provider calls succeeded,
**1** on terminal failure, and **3** while pending or uncertain. Exit 0 proves
provider completion, not quality equivalence or creator approval. Malformed
receipts fail. There is no automatic polling, paid retry or routing adoption. Transport failures or
HTTP 408/5xx after comparison submission exit 3 and retain the saved comparison ID;
definite validation/auth/admission errors keep the usual input/API exit code.
The command prints the native total before submission. Failed arms, unknown
costs, operation IDs and provider job IDs stay in the receipt. The default/max
budget is 8192 tokens per arm including reasoning for this text/vision comparison;
product editor/judge token budgets are separate.

Review the result, then explicitly run `models apply` or `models set` for an
approved selection. This is a provider text/vision test, not a full Production /
Composer tools or completed-3D comparison. Those require native product runs,
immutable baseline/output hashes, source/mesh visual evidence and creator review.
Never auto-promote a model from the CLI exit code alone.

The same existing server operations are discoverable through `assethub api search
routing`, MCP `operation_search` / `operation_describe` / `operation_call`, and
hosted chat operation tools. They share admission, validation, billing and
receipts; public actors cannot discover or call these Internal endpoints.

### Live internal mesh review

`mesh-review run delivery --project <id> --asset Axe --phase mesh_generation --review-config review.toml --out review` prints its internal Web report URL before starting local Blender. Completed findings go to that same run; repeating the command resumes the saved session. Global `--config` remains the auth JSON path.

Use a new output directory when inputs, references, engine or configuration change. Output JSON and render hashes are pinned at first upload. Without `--out`, state is retained under `~/.assethub/state/mesh-reviews`. A hard kill may leave a running row and `.mesh-review-lock`; inspect the owner PID and Blender children before manually removing it. `--no-sync` preserves local-only execution. Source alignment and technical findings do not approve delivery.
