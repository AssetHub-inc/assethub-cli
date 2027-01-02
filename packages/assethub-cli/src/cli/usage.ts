import {defaultBaseUrl} from './types.js'

export const usage = `AssetHub CLI

CLI and MCP are available to all AssetHub users. Workspace permissions and feature availability apply.

Usage:
  assethub --version
  assethub setup [--agent claude-code|codex|cursor...] [--project] [--only <step,...>] [--skip <step,...>] [--no-skills] [--no-auto-update | --auto-update] [--profile <name>] [--workspace <id>] [--api-key-stdin] [--base-url <url>] [--no-app-env] [--dry-run] [--yes] [--print-env] [--json]
  assethub env load [--profile <name>]
  assethub update [--check] [--dry-run] [--yes]   (once a day a newer version installs itself in the background; turn off: setup --no-auto-update or ASSETHUB_NO_AUTO_UPDATE=1)
  assethub doctor [--mcp] [--setup [--agent <name>...] [--project]] [--profile <name>] [--timeout-ms <n>]
  assethub agent dev [--file <transcript.jsonl> [--yes]] [--client claude|codex] [--no-open]   (watch one Claude Code or Codex session live in the browser; asks before recording; no login, and this command uploads nothing, but session hooks you set up separately still can)
  assethub mcp tools [tool-name] [--account] [--profile <name>] [--timeout-ms <n>]
  assethub mcp config --client cursor|codex [--account] [--base-url <url>]
  assethub auth login [--no-browser] [--base-url <url>] [--profile <name>]   (approve in the browser; mints a workspace API key)
  assethub auth login --api-key <key> [--base-url <url>] [--profile <name>]
  assethub auth login --api-key-stdin [--base-url <url>] [--profile <name>]
  assethub auth login --access-token-stdin [--base-url <url>] [--profile <name>]
  assethub auth status [--profile <name>]
  assethub auth logout [--profile <name>]
  assethub workspace list [--query <text>] [--limit <1-100>] [--cursor <cursor>]
  assethub workspace get
  assethub workspace create --name <name> [--operation-id <uuid>]
  assethub workspace use <workspace-id>
  assethub workspace members [--workspace <id>]
  assethub workspace invite --email <email> [--role user|admin] [--resend] [--workspace <id>]
  assethub workspace set-role <user-id> --role user|admin [--workspace <id>]
  assethub workspace remove-member <user-id> [--workspace <id>]
  assethub workspace prepare|sync|analyze|verify --internal --manifest <json> --state <json>
  assethub workspace self-check --internal
  assethub workspace context put --internal --org <uuid> --actor <uuid> --canvas <id> --file <json> [--if-version <n>] [--order <uuid>]
  assethub workspace context get --internal --org <uuid> --actor <uuid> --canvas <id> [--out <json>] [--order <uuid>]
  assethub agent list --project <id> [--private]   (internal)
  assethub agent run <agent-id> --project <id> [--private] --title <text> [--input <file>]... [--revision <n>] [--client claude|codex|other]   (internal: starts a followed run of a saved Agent Builder agent; inputs stay local)
  assethub agent step <run-id> <step-id> start|done|fail|skip [--note <text>] [--picture <file>]...   (internal)
  assethub agent note <run-id> <step-id> --note <text> [--picture <file>]...   (internal)
  assethub agent evaluate <run-id> <step-id> --by check|ai --file <results.json>   (internal: verdicts on the look rules, [{"ruleId","verdict":"pass|fail|unknown","reason","fix"?,"reference"?,"picture"?,"region"?}]; people judge on the web)
  assethub agent wait <run-id> [--timeout <seconds>]   (internal: waits for a person's decision on the web; exit 0 approved, 3 changes requested, 2 still waiting)
  assethub agent resume <run-id>   (internal)
  assethub agent finish <run-id> [--failed | --cancel] --note <text>   (internal)
  assethub agent bench check <suite.json>   (internal: checks rights, budget, inputs and acceptance limits of a benchmark; starts nothing)
  assethub agent bench start <suite.json> --case <id> [--model <id> | --wording <id>]   (internal: prepares one trial folder and prompt for a fresh coding agent; paid commands inside it stop at its budget)
  assethub agent bench submit <suite.json> <trial> --measures <json> [--run <run-id>] | --failed --note <text>   (internal)
  assethub agent bench compare <suite.json> <trial> --against reference|<trial> --winner trial|other|tie --judge <name> --note <text>   (internal)
  assethub agent bench report <suite.json> [--offline]   (internal: pass counts, spread and web approvals)
  assethub project ingest <source-dir> --out-dir <directory> [--exclude-dir <relative-path>...]
  assethub language text|vision --input-json @<json> --operation-id <uuid> [--out <json>]
  assethub canvas download --canvas <id> --out-dir <directory> [--mesh <mesh_asset_id>]
  assethub canvas nodes --canvas <id>
  assethub canvas import --canvas <id> --file <image> [--name <name>]
  assethub canvas context get --canvas <id> [--out <json>]
  assethub canvas context put --canvas <id> --file <json> [--if-version <n>]
  assethub canvas layout --canvas <id> --input-json @<json>
  assethub canvas compare --canvas <id> --source-id <asset-id> --asset-id <asset-id> --out <html>
  assethub moodboard create --input-json @<json> [--operation-id <uuid>]
  assethub moodboard list|get|update|archive [<board-id>] [--input-json @<json>]
  assethub moodboard analyze <board-id> [--revision <uuid>] [--wait]
  assethub image generate --canvas <id> --context <id> [--context-version <n>] [--context-source <key>] [--moodboard-revision <uuid>] --prompt <text> --wait
  assethub models list [--domain <domain>] [--ids-only | --estimate] [--limit <n>]
  assethub models get <model-id> [--estimate]   (compare one default unit with available workspace credits)
  assethub models routing
  assethub models apply --input-json <json|@file|@-> [--dry-run]
  assethub models apply --preset <preset|legacy> [--dry-run]
  assethub models set <role> <model-id|default> [--dry-run]
  assethub models rollback [--dry-run]
  assethub models compare --input-json <json|@file|@-> (persist UUID id in input; reuse identical input to resume)
  assethub models comparison <id> (exit 0: both succeeded; 1: failed; 3: pending/uncertain)
  assethub files import <url> --media-type image|mesh
  assethub files upload <file> --media-type image|mesh
  assethub source create (--file <path> | --source-url <url> | --source-id <id> | --stdin | --stdin-base64 | --stdin-data-uri | --stdin-json | --source-json <json|@file|@-> | --data-uri <uri> | --clipboard) --media-type image|mesh [--file-name <name>] [--content-type <type>]
  assethub capabilities
  assethub api search [query]
  assethub api describe "<METHOD /path>"
  assethub api call "<METHOD /path>" [--path-json <json|@file>] [--query-json <json|@file>] [--input-json <json|@file|@->] [--operation-id <uuid>]
  assethub composer models
  assethub composer refine --list-modes
  assethub composer refine --from-run <run-id> --instruction <text> [--mode standard|thorough|placement|workshop|blender|codex] [--effort light|standard|thorough] [--max-rounds <n>] [--agent-model <provider:id|unambiguous-id>] [--transforms-json <json|@file>] [--wait] [--download --out-dir <dir>]
  assethub composer refine --input-json <json|@file> [--canvas <id>] [--operation-id <uuid>] [--wait] [--download --out-dir <dir>]
  assethub composer refine --from-run <run-id> --skill-assembly [--reasoning low|medium|high] [--agent-model <agents-api model>] [--wait]
  assethub composer run --part <mesh-asset-id>[=<part-image-id>] [--part <mesh-asset-id>[=<part-image-id>]...] --reference <image-asset-id> [--model <id>] [--base-body <mesh-asset-id>] [--whole-guide] [--whole-guide-mesh <mesh-asset-id>] [--agent-model <provider:id|unambiguous-id>] [--mode quick|quality] [--optimize off|light|medium|heavy] [--transforms-json <json|@file>] [--canvas <id>] [--wait]
  assethub composer run --part <mesh-asset-id>=<part-image-id>... --reference <image-asset-id> --model V6 [--optimize off|light|medium|heavy] [--canvas <id>] [--wait]
  assethub composer run --part <mesh-asset-id>... --reference <image-asset-id> --model V5.1 [--reasoning low|medium|high] [--agent-model <agents-api model>] [--transforms-json <json|@file>] [--canvas <id>] [--wait]
  assethub composer run --input-json <json|@file> [--canvas <id>] [--operation-id <uuid>] [--wait] [--download --out-dir <dir>]
  assethub composer run --from-run <run-id> [--transforms-json <json|@file>] [--mode quick|quality] [--wait]
  assethub composer run --node <shape:id> --canvas <id> [--model <id>] [--mode quick|quality] [--operation-id <uuid>] [--wait]
  assethub canvas create [--name <name>] [--operation-id <uuid>]
  assethub canvas list [--cursor <cursor>] [--limit <n>]
  assethub canvas get|use|open [<id>]
  assethub canvas graph-id <canvas-id>
  assethub runs list [--canvas <id>] [--cursor <cursor>] [--limit <n>]
  assethub runs get|watch|wait <run-id> [--interval-ms <ms>] [--timeout-ms <n>] [--summary] [--download --out-dir <dir>]
  assethub runs resume <operation-id> [--wait]
  assethub graph list [--cursor <cursor>] [--limit <n>]
  assethub graph show|export [--canvas <id> | --graph <id>] [--source generated|upload] [--artifact <node-id>] [--out <path>] [--allow-truncated]
  assethub graph lineage --artifact <node-id> [--canvas <id> | --graph <id>] [--source generated|upload] [--direction ancestors|descendants|both] [--depth <n>] [--out <path>]
  assethub graph timeline [--canvas <id> | --graph <id>] [--source generated|upload]   (per-stage wall-clock from node metadata.timing grouped by stage:* tag; graph export keeps metadata.timing)
  assethub graph snapshot <graph-id> [--offset <n>] [--limit <n>]
  assethub graph node <graph-id> <node-id>
  assethub graph image <graph-id> <node-id> [--out <path>]
  assethub evaluate list
  assethub evaluations submit --artifact <asset-id> --report <json|file|@file|@-> [--agent <name>] [--canvas <id>] [--reference <asset-id>...] [--run <run-id>] [--operation-id <uuid>] [--require-pass]
  assethub feedback trace <evaluation-id> [--order <order-id> [--control-order <order-id>]]
  assethub feedback submit --input-json <json|@file|@-> --operation-id <uuid>
  assethub evaluations list [--canvas <id>] [--artifact <asset-id>]
  assethub evaluations get <evaluation-id>
  assethub image generate --input-json <json|@file|@-> [--canvas <id>] [--operation-id <uuid>] [--agent <name>] [--derived-from-run <run-id>] [--from-node <graphId/nodeId> --graph-revision <rev>] [--wait]
  assethub mesh generate --input-json <json|@file|@-> [--canvas <id>] [--operation-id <uuid>] [--agent <name>] [--derived-from-run <run-id>] [--from-node <graphId/nodeId> --graph-revision <rev>] [--wait]
  assethub mesh generate --node <shape:id> --canvas <id> [--model-id <id>] [--params-json <json|@file>] [--operation-id <uuid>] [--wait]
  assethub mesh list [--query <text>] [--cursor <cursor>] [--limit <n>]
  assethub mesh get <mesh-asset-id>
  assethub mesh download <mesh-asset-id> --out-dir <directory>
  assethub image generate --prompt <text> [--file <path> | --source-url <url> | --stdin | --stdin-base64 | --stdin-data-uri | --stdin-json | --source-json <json|@file|@-> | --data-uri <uri> | --clipboard] [--file-name <name>] [--content-type <type>] [--model-id <id>] [--batch-size <n>] [--wait] [--download --out-dir <dir>] [--canvas <id>] [--operation-id <uuid>] [--api-version v2]
  assethub image generate --prompt <text> --source-resource-id <id> --api-version v2 [--model-id <id>] [--batch-size <n>] [--wait]
  assethub mesh generate (--file <path> | --source-url <url> | --source-resource-id <id> | --file-ref-json <json> | --stdin | --stdin-base64 | --stdin-data-uri | --stdin-json | --source-json <json|@file|@-> | --data-uri <uri>) [--file-name <name>] [--content-type <type>] [--model-id <id>] [--name <name>] [--wait] [--download --out-dir <dir>]
  assethub mesh retopo (--source-resource-id <id> | --source-url <url> | --file-ref-json <json> | --stdin | --stdin-base64 | --stdin-data-uri | --stdin-json | --source-json <json|@file|@-> | --data-uri <uri>) --model-id <id> [--file-name <name>] [--content-type <type>] [--wait] [--download --out-dir <dir>]
  assethub rig check (--file <path> | --source-url <url> | --source-resource-id <id> | --file-ref-json <json> | --stdin | --stdin-base64 | --stdin-data-uri | --stdin-json | --source-json <json|@file|@-> | --data-uri <uri>) [--name <name>] [--wait] [--download --out-dir <dir>]
  assethub rig create (--file <path> | --source-url <url> | --source-resource-id <id> | --file-ref-json <json> | --stdin | --stdin-base64 | --stdin-data-uri | --stdin-json | --source-json <json|@file|@-> | --data-uri <uri>) [--model v1.0-20240301|v2.5-20260210] [--rig-type biped|quadruped|hexapod|octopod|avian|serpentine|aquatic] [--spec tripo|mixamo] [--out-format glb|fbx] [--name <name>] [--wait] [--download --out-dir <dir>]
  assethub animate presets [--model v1.0-20240301|v2.5-20260210] [--rig-type <type>]
  assethub animate retarget --resource-id <id> --animation <preset-id> [--animation <preset-id>... up to 5 total] [--out-format glb|fbx] [--bake-animation true|false] [--export-with-geometry true|false] [--animate-in-place true|false] [--name <name>] [--wait] [--download --out-dir <dir>]
  assethub jobs get <job-id> [--download --out-dir <dir>]
  assethub jobs watch <job-id> [--interval-ms <ms>] [--timeout-ms <ms>] [--download --out-dir <dir>]
  assethub production analyze (--file <path> | --source-url <url> | --source-id <id> | --image-url <url> | --file-ref-json <json> | --stdin | --stdin-base64 | --stdin-data-uri | --stdin-json | --source-json <json|@file|@-> | --data-uri <uri> | --clipboard) [--file-name <name>] [--content-type <type>] [--part-extractor <name>] [--part-count few|default|detailed] [--assembly-experiment <json|@file>] [--garment-fit <flag,flag>] [--whole-guide [--whole-guide-mesh <mesh-asset-id>]] [--name <name>] [--base-body <mesh-asset-id>] [--body-construction clothed-scaffold-v1] [--skill-planner-model <model>] [--auto-repair true|false] [--skill-mode auto|manual|off] [--skill-id <id>...] [--context <canvas-id> --context-version <n>] [--wait] [--download --out-dir <dir>]
    Production graph options: --pipeline-depth parts|mesh|composition [--assembly-policy concept-to-character-v1] [--mesh-generation-json <json|@file>]
    V4 mesh options: [--mesh-quality low|high] [--mesh-model <model-id>...] (the run only uses these models; default low = meshGen.tripo_p2_preview)
  assethub production batch (--file <path>... | --files-dir <dir> | --source-id <id>... | --source-url <url>...) --part-extractor <name> [--repeat <n>] [--yes] [--canvas <id>] [--operation-id <uuid>] [--wait [--concurrency <n>]] [--download --out-dir <dir>]
    One production analyze per image × --repeat, on one canvas. Takes the production analyze options. Rerun with the printed --operation-id to resume; nothing is started twice.
  assethub production agents
  assethub production automation --input-json <json|@file|@-> [--canvas <id>] [--operation-id <uuid>] [--wait]
  assethub production status <order-id> [--wait] [--download --out-dir <dir>]
  assethub production execute --order-id <id> --mission-id <id> --task-id <id> [--task-id <id>...] [--part-extractor <name>] [--part-extraction-mode fast|high_quality] [--wait] [--download --out-dir <dir>]
  assethub production run --order-id <id> --mission-id <id> [--run-mode full_auto|approval] [--task-id <id>...] [--part-extractor <name>] [--part-extraction-mode fast|high_quality] [--allowed-model-id <id>...] [--max-iterations <n>] [--max-cost-credits <n>] [--wait] [--download --out-dir <dir>]
  assethub production run --image <file|asset-id> [--canvas <id>] [--part-extractor <name>] [--compose v6|none] [--mesh-model <id>] [--max-parts <n>] [--max-cost <credits>] [--estimate] [--wait] [--download --out-dir <dir>] [--json]
  assethub production watch <order-id> [--interval-ms <ms>] [--timeout-ms <ms>] [--download --out-dir <dir>]
  assethub production intervene <order-id> (--exclude <target-id> | --include <target-id> | --add-part <name> | --rename <target-id>=<name> | --reject <target-id>[=<reason>] | --regenerate <target-id>=<mode> | --set-param <key>=<value> | --ops-json <json|@file|@->)... [--idempotency-key <key>]
  assethub production interventions <order-id>
  assethub production resume <run-id|order-id> [--expected-resume-count <n>] [--wait] [--timeout-ms <ms>] [--download --out-dir <dir>]   (after a fix, pick a stopped or stalled graph run back up; no new start fee; new generation uses credits)
  assethub runs upload <path> [--graph-id <id>] [--stream-id <id>] [--rev <n>] [--description <text>] [--tag <tag>...] [--skip-register] [--dry-run]
  assethub mesh-review run <folder...> --project <name-or-id> [--asset <key>] [--out <dir>] [--baseline <findings.json>] [--review-config <toml>] [--reference <front.png>[,<side.png>[,<back.png>]] | --no-concept "<reason>"] [--phase mesh_generation|high_poly|low_poly|texture] [--skip-hp] [--no-render] [--no-sync] [--dry-run] [--engine-dir <path>]   (internal: registers a live Web review, runs local headless Blender, then syncs to the same report; exit 0 clean, 1 errors found, 2 failure)
  assethub mesh-review sync <findings.json> --project <name-or-id> [--asset <key>] [--preview-mesh <file>] [--preview-video <file>] [--dry-run]   (internal: upload a run made earlier; repeat the same command to resume)
  assethub mesh-review projects [--json]   (internal: list the projects of this key's workspace, id + name)
  assethub mesh-review projects create <name> [--json]   (internal: create a Production Control project in this key's workspace; an existing project of that name is returned, not duplicated)
  assethub parts split (--file <path> | --source-url <url> | --source-id <id> | --image-url <url> | --file-ref-json <json> | --stdin | --stdin-base64 | --stdin-data-uri | --stdin-json | --source-json <json|@file|@-> | --data-uri <uri> | --clipboard | --order-id <id>) [--file-name <name>] [--content-type <type>] [--part-extractor <name>] [--part-count few|default|detailed] [--base-body <mesh-asset-id>] [--skill-planner-model <model>] [--auto-repair true|false] [--skill-mode auto|manual|off] [--skill-id <id>...] [--wait] [--task-id <id>...] [--mission-id <id>] [--all-ready] [--download --out-dir <dir>]
  assethub parts compare (--file <path> | --source-url <url> | --source-id <id> | --image-url <url> | --file-ref-json <json> | --stdin | --stdin-base64 | --stdin-data-uri | --stdin-json | --source-json <json|@file|@-> | --data-uri <uri> | --clipboard) [--file-name <name>] [--content-type <type>] [--preprocess-prompt <text>] [--preprocess-model-id <id>] [--fail-on-preprocess-error] [--part-extractor <name>] [--part-count few|default|detailed] [--wait] [--task-id <id>...] [--mission-id <id>] [--all-ready] [--download --out-dir <dir>]
  assethub autopilot [<image>] --demo [--yolo] [--json] [--max-regen <n>] [--stall-rounds <n>] [--tie-epsilon <x>] [--multiview 2-view|4-view|6-view] [--ab-mode serial|cross] [--credit-budget <n>]
  assethub memory memorize --canvas <id> [--nodes <shape-id>,<shape-id>,...] [--wait] [--timeout <s>]
  assethub memory replay <memory-id> --source <asset-id> [--wait] [--timeout <s>]
  assethub skills list [--runnable] [--cursor <cursor>]   (--runnable: every skill skills run accepts, in one list: the workspace's own, official ones and, for staff, skills shared to staff; each row says its source)
  assethub skills get <skill-id> [--revision <n>]   (a runnable skill whose method cannot be read here yet, such as an official goal skill before its first run, returns its runnable-list entry with fullMethod: false)
  assethub skills memory <skill-id> [--revision <n>] [--images <dir>]
  assethub skills learn --input-json <json|@file|@-> --operation-id <uuid>
  assethub skills update <skill-id> --input-json <json|@file|@->
  assethub skills controls <skill-id> --revision <n> --grant-revision <n> --mode automatic|manual|off [--share]
  assethub skills prepare --input-json <json|@file|@->
  assethub skills proposal <proposal-id>
  assethub skills accept <proposal-id> --input-json <json|@file|@->
  assethub skills validate --input-json <json|@file|@-> [--build <build-id>]
  assethub skills schema
  assethub skills build --goal <text> (--canvas <id>... | --memory <id>...) [--task-kind part_separation|concept_art|part_composition|mesh_generation|mesh_processing|rigging_animation|character_production] [--instructions <text|@file|@->] [--operation-id <uuid>] [--wait] [--dry-run]
  assethub skills build-status <build-id> [--wait]
  assethub skills build-enhance <build-id> --section <section> --current <json|@file|@-> [--note <text>]   (a suggestion only; nothing is written)
  assethub skills build-accept <build-id> --draft-sha256 <sha256> [--operation-id <uuid>]
  assethub skills build-discard <build-id>
  assethub skills run <skill-id> (--file <image> | --image-asset <asset-id>) [--budget <credits>] [--canvas <id>] [--ask <text|@file|@->] [--revision <n> --content-sha256 <sha256>] [--operation-id <uuid>] [--image-model <id>]... [--mesh-model <id>]... [--wait] [--out-dir <dir>]   (PAID: any skill skills list --runnable shows; pays what it uses; past the internal limit it pauses until run-resume. --budget only where the server still asks for one)
  assethub skills run-list [--file <image>] [--all] [--limit <n>]   (runs started from this folder, newest first, with their status)
  assethub skills run-status <skill-id> <run-id> [--wait] [--out-dir <dir>] [--attempts]   (--attempts: also save every image try, named by what the AI check said)
  assethub skills run-resume <skill-id> <run-id> [--add-credits <n>] [--operation-id <uuid>] [--wait] [--out-dir <dir>]   (PAID: continues past the limit; --add-credits only where the server still asks for an amount)
  assethub skills run-verdict <skill-id> <run-id> --verdict keep|not-right [--note <text>]
  assethub skills push <skill-folder|plugin-folder> [--note <text>] [--id <skill-id>] [--dry-run] [--yes] [--on-top]   (save a local agent skill, its scripts and references, as a team skill shared with everyone in the workspace; a Claude Code plugin folder saves each of its skills; shows every file first and blocks secrets, private links and paths for one computer; --yes only after the person agreed to this push)
  assethub skills pull [--agent claude-code|codex|cursor...] [--replace-local <skill-id>]... [--dry-run] [--quiet]   (copy the newest team skills to ~/.agents/skills and link them into each agent; a copy you changed is kept; runs nothing it downloads)
  assethub skills use <skill-id>@<revision|latest>   (pin one team skill revision on this computer, or follow the newest again)
  assethub skills import-goal <skill-folder|skill.json>   (store an authored ag.memory-skill.v8 skill and its references/ files in the workspace; it then shows in skills list --runnable; run it with skills run <skill-id>)
  assethub skills run-answer <skill-id> <run-id> --answer <option> [--wait]   (a goal run that asked a question continues with your answer)
  assethub skills run-stop <skill-id> <run-id>   (a goal run stops after its current step; everything made so far is kept)
  assethub skills official list
  assethub skills official install <skill-id> --revision <n> --content-sha256 <sha256> [--expected-revision <n>] [--expected-grant-revision <n>]
  assethub skills official prepare <skill-id> --input-json <json|@file|@->
  assethub skills official customize <skill-id> --input-json <json|@file|@->
  assethub org search <query>
  assethub org canvases --org <orgId>
  assethub graph export-canvas --org <orgId> --canvas <id>[,<id>...] [--wait] [--timeout <s>] [--out-dir <dir>]

Global options:
  --api-key <key>       Overrides saved auth and ASSETHUB_API_KEY.
  --base-url <url>      Override the selected API origin. Default: ${defaultBaseUrl}.
  --profile <name>      Select this saved profile ahead of environment credentials and origin.
  --workspace <id>      Select workspace scope for this command without changing saved selection.
  --config <path>       Auth config path. Defaults to ~/.assethub/config.json.
  --version             Show installed package version.
  --help                Show help.

Examples:
  ASSETHUB_API_KEY=ah_live_xxx assethub models list
  assethub auth login --api-key-stdin
  assethub setup --dry-run
  assethub setup --only skills --project
  assethub models list --ids-only
  assethub files upload ./input.png --media-type image
  assethub source create --file ./input.png --media-type image
  pbpaste | assethub source create --stdin-data-uri --media-type image
  assethub source create --clipboard --media-type image --file-name clipboard.png
  printf '{"image_url":{"url":"data:image/png;base64,..."}}' | assethub parts split --stdin-json --part-extractor "V1.5" --wait
  base64 -i ./input.png | assethub parts split --stdin-base64 --file-name input.png --content-type image/png --part-extractor "V1.5" --wait
  cat ./input.png | assethub parts split --stdin --file-name input.png --part-extractor "V1.5" --wait
  assethub image generate --prompt "stylized prop concept" --wait
  assethub mesh generate --file ./input.png --wait
  assethub animate presets --rig-type biped
  assethub rig create --source-resource-id mesh_x --rig-type biped --wait
  assethub animate retarget --resource-id rig_x --animation preset:idle --wait
  assethub production analyze --file ./input.png --part-extractor "V1.5" --wait
  assethub production analyze --file ./concept.png --part-extractor v4 --wait --download --out-dir ./character
  assethub production batch --file ./harpy.png --file ./satyr.png --repeat 2 --part-extractor v4 --yes --wait --download --out-dir ./batch
  assethub production run --order-id ord_x --mission-id ms_x --run-mode full_auto --max-cost-credits 200 --wait
  assethub production run --image ./character.png --estimate
  assethub production run --image ./character.png --compose v6 --max-cost 500 --wait --download --out-dir ./out/asset
  assethub production watch ord_x
  assethub runs get run_x --summary
  assethub runs wait run_x --timeout-ms 3600000
  assethub production intervene ord_x --exclude 7 --rename 3="left wing" --idempotency-key review-2026-07-29
  assethub production interventions ord_x
  assethub production resume ord_x
  assethub production resume <run-id> --wait --download --out-dir ./character
  assethub runs upload ./out/pluffy-run-2026-07-30 --dry-run
  assethub runs upload ./out/pluffy-run-2026-07-30 --tag pluffy --description "V3 humanoid, 18 parts"
  assethub parts split --file ./input.png --part-extractor "V1.5" --wait --all-ready
  assethub parts compare --file ./input.png --preprocess-prompt "clean white background, centered product photo" --part-extractor "V1.5" --wait --all-ready
`
