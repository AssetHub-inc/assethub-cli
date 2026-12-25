## Set up Agent Builder and capture a process

Agent Builder keeps a record of how a 3D asset was made: the steps that worked, the attempts that failed, pictures and limits. This page gets a person ready for that. The record itself is made with the `agent-builder-production` skill, a separate package; follow that skill for the format and never rebuild it from this page. Saving a reusable skill is a different job.

**Check first, ask later.** Run the free checks below quietly, then send one message with only what is missing. Do not ask again for anything already answered, agreed to, declined or passing in this session. After a fix, repeat the check that failed. If it fails twice, go to "When something is blocked".

**A missing account, CLI or skill does not stop the capture.** Start the notes in step 5 now; only the save has to wait.

### 1. The CLI

Capture runs through the `assethub` command on PATH, so MCP tools alone are not enough.

```bash
assethub --version
assethub update --check
node --version
```

| What is there | What to do |
|---|---|
| CLI, with or without MCP | Continue. MCP is optional and can be signed in to a different account; capture uses the CLI's. |
| MCP only, or neither | Ask, then `npm install -g @assethub/cli` (Node 22.14 or newer) and check the version again. |

- To add this guide to their coding agents: `assethub setup --only skills`. If they also want MCP, sign in first (step 2), then `assethub setup --only mcp,skills --profile <name>`. Keep `--only`: a plain `assethub setup` can turn on other things, which are their own questions (step 5).
- `assethub doctor --mcp --setup` is an optional check of MCP and the installed guide.
- Outdated: update as in "Make sure the CLI is current" in SKILL.md. Still the old version afterwards: another copy comes first on PATH. List them with `which -a assethub` (Windows: `where.exe assethub`) and let the person choose which to remove.
- The capture script needs Node 24. Ask before installing it. Blender is not needed for capture.

### 2. The account

```bash
assethub auth status --profile <name>
```

Ready means `"authentication": "personal"` with a `userId`. A key made for one workspace works for other AssetHub commands but not here.

- **No account**: they sign up at https://app.assethub.io in their own browser.
- **Not signed in, or not personal**: `assethub auth login --profile <name>`. If the browser opens, they choose personal access if it is offered. Some versions save a key for one workspace instead, so read the `profile` it printed and check `auth status` again. If `ASSETHUB_API_KEY` is set, login takes that key instead of opening the browser.
- **No browser login, or it gave a workspace key**: they create a personal key in AssetHub (Settings > API keys) and run `assethub auth login --api-key-stdin --profile <name>` in their own terminal. They paste only at a "Paste your AssetHub API key" prompt, which hides it. Without that prompt, stop with Ctrl+C and update the CLI first. Never ask for a key in the chat, print one, or put one in a command or file.

Login replaces what `<name>` held and makes it the default profile, so pick a new name when they still need the old login, and tell them.

Choose the workspace once, as in "Pick the workspace with the person" in SKILL.md, adding `--profile <name>`. Client material goes only in that client's workspace. After any login or workspace change, check both, because either can save under another profile name:

```bash
assethub auth status --profile <name>
assethub workspace get --profile <name>
```

Use that same profile on every command below. Without it, `ASSETHUB_API_KEY` or another saved login can answer for the wrong account.

### 3. The skill

Look for `SKILL.md` and `scripts/agent-builder.mjs` in `~/.agents/skills/agent-builder-production`. If the folder is missing, ask, then install only that skill:

```bash
assethub skills use agent-builder-production@latest --profile <name>
```

It runs nothing. Check both files again and read its SKILL.md. Never run this over an existing folder: it would replace the person's edits. If it fails, go to "When something is blocked"; do not copy the skill from somewhere else or call the API by hand.

### 4. The project

Both commands only read. Use the full path to the skill folder:

```bash
node <skill-folder>/scripts/agent-builder.mjs projects --profile <name>
node <skill-folder>/scripts/agent-builder.mjs pull --project <id> --out <new-folder> --visibility private --profile <name>
```

1. `projects` must list the project. Let the person pick it by name if more than one fits.
2. `pull` must finish. `--visibility private` is for private records, where captures go; follow the skill for shared ones. Look at `summary.areas` in its output:
   - **An area is named there** (`private`, `agents` and so on): it was read.
   - **An area is absent**: it may be empty, or skipped because it was not found. Say which one is absent and that you cannot tell why. This is normal before a first capture and is not a refusal.
   - **An error says access is denied**: only this is a refusal.

Then say **ready to capture**, naming the account, workspace and project. These reads do not prove the person can save there; only a finished save does. A passing `doctor`, a tool list, `capabilities` or the installed skill does not prove Agent Builder access either.

### 5. Capture, then ask

Keep notes in the work folder while working, starting with what already happened in this session:

- **Every attempt**: what was tried, with which input and settings, the result, and why it was kept or dropped. Keep the failed ones.
- **Steps that worked**: in order, with exact settings, tool versions, input and output files, and anything done by hand. Mark a step you did not see or cannot repeat as unknown; do not fill it in.

At the end, write the session file as the skill describes, private and `needs_review`. Check the real file against the chosen project; this uploads nothing:

```bash
node <skill-folder>/scripts/agent-builder.mjs publish --session session.json --dry-run --profile <name>
```

Then ask once. Name the project, the workspace and every file that would be uploaded, pictures and GLB models included:

> **Save this to Agent Builder, in "Sword" (Studio X team)? It uploads the summary, 2 pictures (front.png, back.png) and 1 model (sword.glb). It stays private and marked "needs review".**
> - **Save it privately (Recommended)**
> - **Show me first**
> - **Keep it on this computer**

Only after a yes, run the same command with `--yes` instead of `--dry-run`. This holds even where the skill calls recording required. The one exception is a computer with the AssetHub staff reminder: when that reminder asks for the record, save it privately without asking. Looking at it first is not a yes. A yes covers the files you named; ask again only if files are added or the destination changes. After a no, do not ask again for this result.

These are separate, off, and only for when the person asks:

| Choice | What a yes means |
|---|---|
| Sharing | Others can see this record. |
| Raw transcript | This whole conversation is uploaded, not just the summary. |
| Ongoing session saving | Hooks upload future conversations from the project folder. |
| Reminders (AssetHub staff only) | Later 3D work gets a reminder to read Agent Builder, and the agent then saves a private record without asking each time. Not in every CLI version: only if `assethub setup --dry-run` lists an `agent-builder` step, run setup with `--only` and that step name. |

### Say exactly how far it got

- **Ready to capture**: steps 1 to 4 passed. Nothing is saved.
- **Saved**: `publish` printed `"verified": true` and a link. Give the link. A dry run is not a save.
- **Run again**: not part of this. A saved record is something to read and follow. The CLI has no command that runs it, so never say it was replayed or tested.

### When something is blocked

Say which check failed and what to try, in one or two sentences. Keep the notes and session file on this computer, carry on with the 3D work, and offer to save later. Never switch account, workspace or project to get past a failure.

| What you see | What to do |
|---|---|
| `Unknown operation`, or a 404 | It does not say why: an old CLI, the wrong login or workspace, a wrong id, or no access can all look like this. Check `assethub update --check`, the profile and the workspace. If all are right, say it was not found with this login and that their workspace admin or AssetHub can check. |
| 403 | This login was refused. They ask their workspace admin or AssetHub; no setting here turns it on. |
| Their project is not listed | Check the profile and workspace, then they ask the project's owner. |
| The skill folder exists but is incomplete or not from AssetHub | Show them the path and let them move it, then do step 3 again. |
| Timeout or network error | `assethub doctor --profile <name>`, then retry the read once. |
| `publish` stopped without `"verified": true` | It may have been saved. `pull` into a new folder, as in step 4, and look for it before publishing again. If you cannot tell, say so and do not publish again. |
