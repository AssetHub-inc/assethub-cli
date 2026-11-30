---
name: vlm-agent-pipeline-design
description: >-
  Use when designing a new VLM/image agent pipeline, writing judge or extraction prompts,
  adding prefix caching or exact-output VLM caching, or modifying retry loops in Artifact Graph
  and Character Pipeline stages. Documents lessons from the PR #2428 try-on judge and outfit-read
  caching regressions and defines mandatory guardrails for prompt structure, image-slot contracts,
  cache eligibility, input digests, and pre-merge verification.
version: 1.0.0
---

# VLM Agent Pipeline Design & Caching Guardrails

Use this skill whenever you add a new VLM-backed pipeline stage, write or refactor judge/extractor prompts, introduce prefix or exact-output caching, or wire bounded retry loops.

## Incident Baseline (assethub-ml PR #2428 -> PR #2433 + PR #2436)

Two distinct regressions occurred on 2026-11-30 when `assethub-ml` PR #2428 extended VLM prefix splitting and exact-output caching across V5, Try-On, and Outfit Swap stages:

1. **Semantic drift from retroactive prefix splitting (`tryon_judge`, fixed in PR #2433):**
   - `split_for_prefix_cache` split `tryon_judge` and prepended a brand-new opening sentence into `system`: *"Judge whether the isolated garment cutout in image 2 matches the mannequin view in image 1."*
   - Image 1 is a plain white mannequin wearing aqua placeholder underwear (and/or lower garments), **not** the target garment. Only camera angle, side, scale, and position should match image 1.
   - Because `system` instructions carry higher authority than `user` instructions, the judge took the new sentence literally and rejected valid cutouts as *"does not match the shorts shown on the mannequin"*.
   - Production pass rate dropped sharply (outfit swap cutouts: 64% -> 19% across 124 checks; plain V5 try-on: 93% -> 75% on 1 run). Each rejection triggered a fresh worn + cutout redraw pair, and pieces hitting the retry cap were dropped (one swap run produced 67 drawing pairs and lost 5 of 6 pieces).
   - The hoisted static tail was only ~435 characters (~90 tokens), far below provider prefix-cache minimums (1,024+ tokens), so the split delivered zero cache savings.
2. **Exact-output cache replaying rejected schema-retried outputs (`outfit_read`, fixed in PR #2436):**
   - PR #2428 widened deterministic `exactCacheKey` reuse from `PREFIX_STAGES` to every non-sampled stage except `"plan"`.
   - `outfit_read` (like `plan`) returns HTTP 200 / `state:succeeded` JSON that is subsequently schema-validated by the reactor and retried up to 3 times with `problems`. When attempt 2 produced the same validation errors as attempt 1, attempt 3 had the identical `(model, stage, prompt, picture)` key, so the exact cache immediately replayed attempt 2's invalid JSON instead of calling the VLM again.
   - Separately, `_input_digest()` checked top-level `payload.sha256` / `contentSha256` / `blobKey`, omitting Artifact Graph's authoritative `payload.blobRef.key`, and test simulators returning constant placeholder `blobKey`s across retries silently triggered false exact-cache hits.

---

## Core Design Rules for New Agent Pipelines

### 1. Design Prefix Caching at Prompt Authoring Time — Never via String Surgery

- Author every new multi-call stage with an explicit `(system, user)` split from day one:
  - `system`: stage-invariant role, rubric, image-slot contract, and JSON output schema.
  - `user`: per-part, per-view, or per-round variables plus the image inputs.
- If retrofitting an existing single-string prompt into `(system, user)`:
  - **Pure substring relocation only.** Never invent, paraphrase, condense, or add a bridging sentence in `system`.
  - If the prompt cannot be split cleanly without writing new words, leave it unsplit.

### 2. Enforce Provider Minimum Prefix Length Before Hoisting

- Major VLM providers require a minimum static prefix to activate KV/prompt caching (typically **>= 1,024 tokens / ~4,000+ characters** on OpenAI, Anthropic, and Gemini; higher on some models).
- Do not split short prompts (~100–300 token rubrics). Moving a short instruction into `system` yields zero cache hit rate while changing prompt weighting between `system` and `user`.
- Keep `PREFIX_STAGES` strictly limited to stages that actually have a split branch and meet the token-length floor; remove dead entries promptly.

### 3. Specify Explicit Image-Slot Authority Contracts

Whenever a VLM prompt takes 2+ images, state explicitly what each image **IS** and **IS NOT** authoritative for:

- Distinguish **content references** (concept art, target garment crop) from **geometric/scaffold references** (plain mannequin, aqua underwear, lower-layer mask, pose-prepared body).
- Never write vague comparison verbs like *"matches image 1"* when image 1 is a scaffold, mannequin, or under-layer. Name the exact axes to match (camera angle, side, framing, scale, position) and the exact elements to ignore (mannequin skin, placeholder underwear, lower garments).
- Document image order once in code and keep the prompt wording synchronized with the `inputs=[...]` list.

### 4. Classify Stages Before Enabling Exact-Output Caching

Transport/node success (`state:succeeded`) is **not** semantic or schema acceptance. Before enabling deterministic exact-output caching (`exactCacheKey`) on a stage, classify it into one of three buckets:

| Stage Class | Example Stages | Exact-Output Cache Policy |
| --- | --- | --- |
| **Sampled / stochastic** | `delivery_review` (majority-vote passes) | **Forbidden** (`sampled=True`). Repeated calls must draw independent samples. |
| **Schema-retried planners / extractors** | `plan`, `outfit_read` | **Forbidden** (list in `EXACT_CACHE_EXCLUDED_STAGES`). A `state:succeeded` JSON output can fail downstream schema checks and be retried with identical inputs or repeat `problems`; caching replays the rejected JSON and kills the retry budget. |
| **Deterministic evaluators / routers on changing artifacts** | `image_qa`, `mesh_qa`, `mesh_route`, `tryon_judge`, `outfit_look_judge`, `review`, `source_fidelity` | **Allowed**, provided every retry changes at least one input artifact digest or prompt field (e.g., new redraw blob, new mesh contact sheet, new round report). |

Rule of thumb: **Any stage whose reactor retries after reading a `state:succeeded` JSON artifact without regenerating an input artifact MUST be excluded from exact-output caching.**

### 5. Hash Authoritative Content Digests in Both Runtime and Simulators

- Input-artifact hashing (`_input_digest`) must inspect every authoritative content field produced by the runtime:
  1. `payload.sha256`
  2. `payload.contentSha256`
  3. `payload.blobKey`
  4. `payload.blobRef.sha256` and `payload.blobRef.key` (the authoritative image reference in Artifact Graph)
  5. Fallback: `{"id": artifact.get("id"), "updatedAt": artifact.get("updatedAt")}`
- **Simulator fidelity rule:** In offline reactor simulators (`test_outfit_swap.py`, etc.), never assign a constant placeholder `blobKey` across retry attempts (e.g., `f"{stage}-{output_key}.png"` when `output_key == ""`). Always include the request `spec["key"]` (or attempt id) so simulated redraws produce distinct blob keys just like production storage.

### 6. Respect Retry-Loop Blast Radius on Judges

- A VLM judge inside a bounded generate-and-retry loop has asymmetric failure cost:
  - One false negative triggers an entire expensive generation cycle (e.g., `tryon_worn` + `tryon_cut`) and, once the retry cap is exhausted, silently drops the part or garment from the final asset.
- Treat any edit to a judge's prompt, system/user split, or temperature/model routing as a contract-sensitive change — never as a transparent performance refactor.

---

## Pre-Merge Verification Checklist

Complete every applicable check before merging a new agent stage or caching change:

1. **Rendered payload diff:** Print or assert the exact `(system, user)` strings sent to the VLM before and after the change. Verify zero invented instructions, zero altered image-index references, and zero dropped constraints.
2. **Prefix size check:** For every stage in `PREFIX_STAGES`, confirm the hoisted `system` prompt is invariant across sibling calls **and** long enough to clear the provider cache minimum (otherwise do not split it).
3. **Downstream reactor & retry tests:** Do not stop at `test_prompt_cache_and_memory.py`. Run the full downstream reactor test suites that exercise multi-attempt retries, schema-validation retries, redraws, and cap drops (e.g., `test_outfit_swap.py`, `test_v5_0_*_try_on*.py`, `character_pipeline/v5/`).
4. **Judge pass-rate canary:** When changing any judge prompt or message structure, evaluate pass rate and rejection reasons on a pinned batch (or monitor early production runs immediately after deploy) for:
   - Pass-rate drop compared to baseline on the same model and temperature.
   - New recurring refusal wording pointing at the wrong image slot (e.g., mannequin/scaffold attributes).
   - Sudden jump in retry counts or cap-dropped parts.
