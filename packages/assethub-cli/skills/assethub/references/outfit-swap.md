# Swap outfit

Dress a finished V5 character in new clothes, taken from a picture or from another finished character. The result is a new character mesh, saved next to the original; the original is never changed.

Use this when the person asks to put an outfit on a character, change a character's clothes, dress X like Y, or give X the outfit of Y. It needs a **finished V5 character** to dress (made by V5 Character Assembly). If the workspace does not have the swap yet, every command answers `OUTFIT_SWAP_NOT_AVAILABLE` ("Swap outfit is not available for this workspace."): say that sentence and stop.

## The flow

1. **List the characters (free).**

   ```bash
   assethub outfit-swap characters
   ```

   Newest first. Each row has `id`, `name`, `shortId`, `pieceCount`, `madeOn` and a short-lived `thumbUrl`. Download each thumbnail you show to a temporary file and open it with the Read tool, so the person sees the characters, not just names. `nextCursor` not null means older ones follow: `--cursor <nextCursor>`, or `--all` for every page.

2. **The person picks.** Ask with your question tool: which character to dress, and the outfit source: a picture they have, or another character from the list. Use names in the options, never ids. Two rows with the same name: tell them apart by date and picture.

3. **Start.** Pass the character by `shortId` (or the full `id`); a name works too when it is unique. Never guess between two matches: the command stops with the candidates (`CHARACTER_NOT_RESOLVED`, `matches`) and you ask again.

   From a picture (PNG, JPG or WebP, up to 22 MB), free until go:

   ```bash
   assethub outfit-swap start --body <shortId> --picture ./outfit.png --operation-id <uuid>
   ```

   The command uploads the picture, starts the swap and waits (usually 1–3 minutes) until the picture is read and the try-on check is drawn. It ends in one of:
   - `status: "ready"`: show the person the pieces found (`pieces`: `label`, `supported`, `suggested`) and the hold (`quote.credits`), then step 4.
   - `status: "needs_person"`: the picture has more than one person. Ask whose outfit (`people[].label`), then `assethub outfit-swap preview <swapId> --person <n>`, which waits for its check and ends in `ready`.
   - `status: "nothing_to_take"`: no clothes found. Nothing was charged. Ask for another picture.

   From another character, it starts right away and holds nothing; only a rig for a character that has none is charged (50 credits each). Ask once ("This puts <source>'s outfit on <body>. It may use up to 100 credits for rigs. Go ahead?"), then:

   ```bash
   assethub outfit-swap start --body <shortId> --outfit-from <shortId> --yes --watch --operation-id <uuid>
   ```

4. **Ask before go (the paid step).** One question: the pieces that will be made, any piece that will not (`supported: false`, with `why`), and the hold: "Making these holds 1,050 credits; you are charged only for the steps that run." Offer to drop pieces. Never run go without a yes in this conversation.

5. **Go, and watch.** Pass the quote the person agreed to as `--max-credits`, and the pieces they chose (by `pieces[].id`) if they changed the suggestion:

   ```bash
   assethub outfit-swap go <swapId> --yes --max-credits <quote.credits> [--pieces jacket,jeans] --operation-id <uuid> --out-dir ./out/<name>
   ```

   It takes 15–45 minutes. Pass on the stderr progress lines now and then (one line per piece step), not every poll. On exit 3 the swap keeps running: continue with `assethub outfit-swap status <swapId> --watch --out-dir ./out/<name>`. Never run go again with a new operation id: that would hold a second time. A lost answer: run the same go with the **same** `--operation-id`.

6. **Show the result.** `swap.result`:
   - `outcome: "delivered"`: the new character is `result.assetId` (`mesh_…`). With `--out-dir` it is already downloaded; otherwise `assethub mesh download <assetId> --out-dir ./out/<name>`. Show `result.thumbUrl` (download and open it) and give the file path.
   - `outcome: "needs_adjustment"`: saved, but some pieces (`result.fit.flags`) did not pass the fit check. Show it and say a person should look before using it. Do not call it done.
   - `outcome: "failed"`: say `result.reason` in plain words and what was charged (`money.spentCredits`). Do not start again without asking.
   - `result.leftOut`: pieces that could not be made, each with a reason. Say them.

## Other commands

| Command | What it does |
|---|---|
| `assethub outfit-swap status <swapId>` | One read: status, pieces, quote, progress, result. `--watch` waits until it needs the person or ends. |
| `assethub outfit-swap preview <swapId> [--pieces a,b] [--person n]` | Free. Draws another try-on check for these pieces. The drawing itself is not shown outside the canvas; only whether it passed. |
| `assethub outfit-swap cancel <swapId>` | Stops it; only the steps that ran are charged. |

## Rules

- Ask once before go and before a start from a character. `go` without `--yes` only prints the quote (exit 2) and holds nothing.
- Keep the `swapId` and every `--operation-id` you used; give the `swapId` to the person so they can find it again.
- Only the person who started a swap can make it (go). Another member gets `OUTFIT_SWAP_CREATOR_ONLY`.
- Try-on drawings, cut-out pieces and per-piece meshes are not downloadable; only the finished character is.
- MCP: `operation_call` with `listOutfitSwapCharacters`, `startOutfitSwap`, `getOutfitSwap`, `previewOutfitSwap`, `goOutfitSwap`, `cancelOutfitSwap`. The picture goes through the upload first (`/files/presign` + `/files/complete`, `mediaType: "image"`) and its `uploadId` is `pictureUploadId`. Start and go need an `Idempotency-Key`.
