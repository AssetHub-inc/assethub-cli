---
name: agent-builder-bench
description: Measure how reliably a saved AssetHub Agent Builder agent can be repeated by fresh coding agents, and compare models or wordings (internal). Covers permission to use the art, the credit limit, the acceptance checks, the trials and the report. Use for "再現性をベンチマークして", "ゴールデンテスト", "モデルを比べて", "どの書き方が良いか", "benchmark this agent".
---

# Benchmark a saved agent

You are the operator. The agent under test is a different, new session that sees only its trial folder. Never do a trial yourself: you know the suite and the accepted version.

## 1. Write the suite

Copy [references/suite.example.json](references/suite.example.json) into a private folder, not into a repository: it names client art. For an Agent Builder prompt, use only the specified agent, project, visibility, workspace and revision. Pick cases appropriate for that agent. Remove comparison models and wordings unless requested. For a separate cross-agent study use one character, one weapon and one prop. Fill in every case, then:

```sh
assethub agent bench check <suite.json>
```

It refuses to go on until these are settled. Ask the person; never fill them in yourself.

| Field | What the person decides |
|---|---|
| `rights` | Who owns the art, which workspace may keep the results, and that it may be used for a `benchmark` and shown to model providers (`send-to-models`). `confirmedBy` is the person who said so. An earlier job with the same art is not permission. |
| `maxCredits` | The limit for the suite and for one trial. The suite limit must cover all planned trials at their full limit. |
| `prices` | The most one result of a paid command may cost, for example `"mesh generate": 165`. A command without a price cannot run in a trial. |
| `acceptance` | The checks and their limits, taken from the delivery conditions. Not equal vertices, and not "an AI judge passes everything": the judges fail versions that people accepted. |

Pin `agent.revision` and the `sha256` of every input (`shasum -a 256 <file>`). `reference` is the accepted version. It stays with you.

## 2. Run the trials in this order

```sh
assethub agent bench start <suite.json> --case weapon                   # baseline, 3 times
assethub agent bench start <suite.json> --case weapon --model astra     # then another model
assethub agent bench start <suite.json> --case weapon --wording strict  # then another wording
```

The baseline comes first because it shows how much results differ by chance. Later trials change one thing at a time. `start` starts no agent and spends nothing. It prints a folder, a client and a model: open a new session there and give it `PROMPT.md`. Turn memory off when the client allows it, because the folder cannot hide earlier conversations.

Inside the folder every command uses the approved workspace, and each paid command first takes its price out of the budget. At the limit it does not run. A batch counts once per result. This stops mistakes, not an agent that calls the API in another way, so compare with the credit history afterwards.

## 3. Measure and hand in

Measure `output/` yourself with the same script for every trial. Write the numbers as `{"triangles": 9400}` and leave out what you could not measure: it counts as unknown, never as a pass.

```sh
assethub agent bench submit <suite.json> <trial> --measures numbers.json --run <run-id>
assethub agent bench submit <suite.json> <trial> --failed --note "<what stopped it>"
assethub agent bench compare <suite.json> <trial> --against reference --winner trial|other|tie --judge <name> --note "<why>"
```

Hand in failures too. Leaving them out makes the agent look better than it is. For `compare`, put both renders side by side with the same camera, and do not tell the judge which is which.

## 4. Report

```sh
assethub agent bench report <suite.json>
```

- A person's acceptance is read from the review step they approved on the web. Nothing here can set it.
- "within the baseline spread" means no difference was shown, not that the two are equal.
- Trials made before an input, limit, price, model, wording or revision changed are left out.
- Show the pictures with the numbers. Say how many trials there were, what failed and what was not measured.

Feed what failed back into the agent as a new revision, set `agent.revision` to it, and run the baseline again.

## Prepare a repeatability benchmark

For a scorecard, keep all cases on the same saved agent, revision, project and workspace. The scorecard uses only the current baseline. Comparison variants stay in the regular report.

Before starting an Agent Builder benchmark, add this top-level field to the suite. This is required for uploads. Legacy local reports can omit it. Replace the example with the settings you intend to use.

```json
{
  "repeatability": {
    "targetsPercent": {"reliability": 95, "similarity": 90, "acceptance": 85},
    "steps": [
      {"id": "fit", "provider": "example", "model": "mesh-v2", "toolVersion": "4.3.2", "temperature": null, "seed": 42}
    ]
  }
}
```

Use null for unknown or unsupported temperature and seed. The example targets are the defaults. With this field, each new trial gets a config.json with the revision, model, declared steps and input hashes. The prompt tells the operator to stop if a required setting cannot be honored. These are declarations. The CLI cannot enforce or attest provider behavior. Changing a step or the reference changes the trial fingerprint. Older suites without this field retain their existing fingerprint.

To measure shape, add a check such as `{"id":"silhouette-iou-percent","label":"Mean silhouette overlap (%)","min":85}` and provide a private reference for each case. The evaluator renders the reference and output with matching front, side and back cameras. For each view, divide the silhouette intersection area by the union area, then average the three ratios and multiply by 100. Submit this percentage in the measures file. Omit it when evidence is unavailable. The CLI does not render or judge the model.

```sh
assethub agent bench report suite.json --workspace <workspace-id> --upload
```

When the user requests the Builder upload, use the personal CLI login for the same account. Confirm that the installed command supports --upload before spending credits. Use the workspace from the prompt. Send the completed baseline once and report its receipt. Only the uploader sees these results in Agent Builder. If acknowledgement is lost, retry this report command with the original suite and state, omitting any --scorecard file already written. Do not repeat generation.

Only case IDs, aggregate counts, checksums and configuration metadata belong in this report. Keep credentials, client names and confidential information out of identifiers and tool settings. To keep the report local, omit --upload. Add --offline to skip web approval lookups. Optional --scorecard <new-file.json> writes a local copy. The signed-in dialog refreshes automatically.

Reliability counts submissions out of planned trials after all trials close. Overlap requires every submission to be measured. Acceptance requires technical checks and verified human approvals for passing outputs. Offline, incomplete or unverified evidence leaves the corresponding result unknown. Credit totals cover tracked CLI calls only.
