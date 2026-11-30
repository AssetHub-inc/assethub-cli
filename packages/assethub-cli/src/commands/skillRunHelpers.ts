import {
  type SkillListPage,
  listRunnableSkills,
  nextSkillRunAction,
  saveSkillRunAttempts,
  saveSkillRunOutputs,
  waitForSkillRun,
} from '../skillRun.js'
import {AssetHubApiError} from '@assethub/api-client'
import {stderr} from 'node:process'
import {print} from '../cli/args.js'
import type {CommandContext} from '../cli/types.js'

/**
 * The title saved files are named after. A skill shared to staff lives in its
 * owner's workspace, so the staff member who ran it is refused its definition
 * (403); read the title from the shares list instead, else use the skill id.
 */
const skillRunTitle = async (ctx: CommandContext, skillId: string) => {
  try {
    return (await ctx.client.v2.getWorkspaceSkill(skillId)).skill.title
  } catch (error) {
    if (
      !(error instanceof AssetHubApiError) ||
      (error.status !== 403 && error.status !== 404)
    )
      throw error
    const shares = await ctx.client
      .request<{items: {skillId: string; title: string}[]}>(
        'v2',
        '/workspace-skills/shares',
        {method: 'GET'},
      )
      .catch(() => undefined)
    return shares?.data.items.find(share => share.skillId === skillId)?.title ?? skillId
  }
}

/**
 * Wait for a skill run, saying each change in one plain line on stderr, then
 * save what it made (when there is a folder to save into) and print the end
 * state with the next command to run.
 */
export const finishSkillRun = async (
  ctx: CommandContext,
  input: {
    skillId: string
    runId: string
    wait: boolean
    outDir?: string
    sourceFileName?: string
    skillTitle?: string
    extra?: Record<string, unknown>
    /** Also save every image try, checked or not (`run-status --attempts`). */
    attempts?: boolean
  },
) => {
  const {run, timedOut} = input.wait
    ? await waitForSkillRun({
        client: ctx.client,
        skillId: input.skillId,
        runId: input.runId,
        onProgress: line => stderr.write(`${line}\n`),
      })
    : {
        run: await ctx.client.v2.getWorkspaceSkillRun(
          input.skillId,
          input.runId,
        ),
        timedOut: false,
      }
  // A failed fan-out run still carries verified outputs: the parts that
  // passed their own review. Keep them; only verified outputs are saved.
  const files =
    (run.status === 'completed' || run.status === 'failed') && input.outDir
      ? await saveSkillRunOutputs({
          client: ctx.client,
          run,
          outDir: input.outDir,
          sourceFileName: input.sourceFileName,
          skillTitle: input.skillTitle ?? (await skillRunTitle(ctx, input.skillId)),
        })
      : undefined
  for (const file of files?.saved ?? []) stderr.write(`Saved: ${file.path}\n`)
  // A goal run that ended without a verified result still made drafts; save
  // them so --out-dir is not empty after a paid run.
  const goalEndedUnverified =
    run.kind === 'goal' &&
    run.status !== 'running' &&
    !run.outputs.some(output => output.verified)
  const tries =
    (input.attempts || goalEndedUnverified) && input.outDir
      ? await saveSkillRunAttempts({
          client: ctx.client,
          run,
          outDir: input.outDir,
          sourceFileName: input.sourceFileName,
          skillTitle: input.skillTitle ?? (await skillRunTitle(ctx, input.skillId)),
        })
      : undefined
  for (const file of tries?.saved ?? [])
    stderr.write(`Saved try ${file.attempt} (${file.check}): ${file.path}\n`)
  // The run's own AI check said no to its last try: the person's assistant
  // can pick it up here instead of the person paying for a new run blind.
  const lastCheck = [...run.verdicts].reverse().find(v => v.pass !== null)
  const rejected =
    lastCheck?.pass === false &&
    run.status !== 'completed' &&
    run.status !== 'running'
      ? {attempt: lastCheck.attempt, reason: lastCheck.reason}
      : undefined
  print({
    ...input.extra,
    ...run,
    ...(timedOut ? {timedOut: true} : {}),
    ...(files ? {saved: files.saved, saveFailed: files.failed} : {}),
    ...(tries ? {attempts: tries.saved, attemptsFailed: tries.failed} : {}),
    ...(rejected ? {rejected} : {}),
    next: rejected
      ? `The AI check rejected try ${rejected.attempt}. Offer to fix it here: assethub skills run-status ${run.skillId} ${run.runId} --attempts${input.outDir ? '' : ' --out-dir <folder of the original>'}, then follow "When the AI check says no" in the assethub skill.`
      : nextSkillRunAction(run),
  })
  if (timedOut) process.exitCode = 3
  else if (
    run.status === 'failed' ||
    run.status === 'cancelled' ||
    (files?.failed.length ?? 0) > 0 ||
    (tries?.failed.length ?? 0) > 0
  )
    process.exitCode = 1
}

/**
 * `skills run | run-status | run-resume | run-verdict`: a workspace skill is
 * read from the server and run there; nothing about it is stored locally
 * except the canvas import receipt for the source image.
 */
/** How `skills run` starts the skill it was given; see `runnableSkillList`. */
export type RunPin = {
  skillId: string
  title: string
  revision?: number
  contentSha256?: string
  goal?: true
  shareId?: string
  showcase?: true
}

/**
 * The one list of skills `skills run` accepts: this workspace's, official
 * ones and, for staff, the skills shared to staff. A key that may not read
 * shares (not staff, or the share gate off) just gets the rest.
 */
export const runnableSkillList = (ctx: CommandContext) =>
  listRunnableSkills(
    async cursor => {
      const page = await ctx.client.v2.listWorkspaceSkills({cursor})
      // The server sends schemaVersion and origin; the summary type predates them.
      return {
        items: page.items as unknown as SkillListPage['items'],
        nextCursor: page.nextCursor,
        showcase: page.showcase,
      }
    },
    async () => {
      try {
        return (await ctx.client.v2.listStaffSharedWorkspaceSkills()).items
      } catch (error) {
        if (
          error instanceof AssetHubApiError &&
          (error.status === 403 || error.status === 404)
        )
          return null
        throw error
      }
    },
  )
