import {parseMeshReviewArgs} from '../meshReview/args.js'
import {runMeshReviewCommand} from '../meshReview/command.js'
import {
  explainMeshReviewError,
  formatMeshReviewProjectCreated,
  formatMeshReviewProjects,
} from '../meshReview/errors.js'
import {
  createMeshReviewProject,
  listMeshReviewProjects,
} from '../meshReview/projects.js'
import {findEngineCli, runEngine} from '../meshReview/runEngine.js'
import {prepareMeshReviewSession} from '../meshReview/session.js'
import {MeshReviewSyncError, syncMeshReview} from '../meshReview/syncMeshReview.js'
import {env, stderr, stdout} from 'node:process'
import {print} from '../cli/args.js'
import type {CommandContext} from '../cli/types.js'

/**
 * `assethub mesh-review run <folder>` runs the review engine locally (headless Blender) and
 * syncs findings + renders to Production Control; `mesh-review sync <findings.json>` uploads a
 * run made earlier. Repeating a command after an uncertain response resumes the same run.
 */
let activeLocalMeshReviewAbort: AbortController | undefined

export const abortActiveLocalMeshReview = (): boolean => {
  if (!activeLocalMeshReviewAbort) return false
  activeLocalMeshReviewAbort.abort()
  return true
}

export const commandMeshReview = async (
  subcommand: string | undefined,
  positionals: string[],
  ctx: CommandContext,
): Promise<void> => {
  const args = parseMeshReviewArgs(subcommand, positionals, ctx.flags as never)
  const controller = new AbortController()
  activeLocalMeshReviewAbort = args.mode === 'run' || args.mode === 'sync' ? controller : undefined
  try {
    const outcome = await runMeshReviewCommand(args, {
      auth: ctx.auth,
      signal: controller.signal,
      runEngine,
      prepareSession: prepareMeshReviewSession,
      sync: syncMeshReview,
      listProjects: listMeshReviewProjects,
      createProject: createMeshReviewProject,
      findEngineCli: engineDir => findEngineCli({engineDir, cwd: process.cwd(), env}),
      log: line => stderr.write(`${line}\n`),
    })
    if (args.mode === 'project-create' && !args.json) {
      stdout.write(`${formatMeshReviewProjectCreated((outcome.result as {project: Parameters<typeof formatMeshReviewProjectCreated>[0]}).project)}\n`)
    } else if (args.mode === 'projects' && !args.json) {
      stdout.write(`${formatMeshReviewProjects((outcome.result as {projects: Parameters<typeof formatMeshReviewProjects>[0]}).projects)}\n`)
    } else {
      print(outcome.result)
    }
    process.exitCode = outcome.exitCode
  } catch (error) {
    if (error instanceof MeshReviewSyncError) {
      stderr.write(`[mesh-review] ${explainMeshReviewError(error, {profile: ctx.auth.profile, workspaceId: ctx.auth.workspaceId})}\n`)
      process.exitCode = 2
      return
    }
    throw error
  } finally {
    activeLocalMeshReviewAbort = undefined
  }
}
