#!/usr/bin/env node
import {AGENT_IDS, syncInstalledSkill} from './agentSetup.js'
import {CliExecutionError, activeExecution} from './execution.js'
import {installHooks as installSessionHooks, runHooksCommand} from './hooks/index.js'
import {
  FEATURE_NOT_AVAILABLE_MESSAGE,
  describeError,
  isFeatureNotAvailableError,
  trustSystemCertificates,
} from './networkErrors.js'
import {cliVersion} from './setup.js'
import {offerAssetHubSkill, offerTeamSkill, rememberSkillOptOut} from './skillOffer.js'
import {runBenchCommand} from './agentBench/command.js'
import {guardTrialSpend} from './agentBench/spend.js'
import {runAgentCommand} from './agentRun/command.js'
import {AssetHubApiError, WorkspaceClientError} from '@assethub/api-client'
import {realpathSync} from 'node:fs'
import {argv, exit, stderr, stdout} from 'node:process'
import tls from 'node:tls'
import {fileURLToPath} from 'node:url'
import {commandAgentDev, stopActiveAgentDev} from './agentDev/command.js'
import {hasFlag, parseArgs, print} from './cli/args.js'
import {createContext} from './cli/auth.js'
import {creditFailure} from './cli/credits.js'
import {usage} from './cli/usage.js'
import {commandApi} from './commands/api.js'
import {commandAuth} from './commands/auth.js'
import {commandCanvas} from './commands/canvas.js'
import {commandComposer} from './commands/composer.js'
import {commandEnv, commandFiles} from './commands/envFiles.js'
import {commandEvaluations, commandFeedback} from './commands/evaluations.js'
import {commandGraph} from './commands/graph.js'
import {commandImage} from './commands/image.js'
import {commandLanguage, commandMoodboard} from './commands/languageMoodboard.js'
import {commandMemory} from './commands/memory.js'
import {commandMesh} from './commands/mesh.js'
import {abortActiveLocalMeshReview, commandMeshReview} from './commands/meshReview.js'
import {
  commandDoctor,
  commandMcp,
  commandProject,
  commandUpdate,
  noticeUpdate,
} from './commands/misc.js'
import {commandModels} from './commands/models.js'
import {commandOrg} from './commands/org.js'
import {commandParts} from './commands/parts.js'
import {commandProduction} from './commands/production.js'
import {commandAnimate, commandJobs, commandRig} from './commands/rigAnimate.js'
import {commandRuns} from './commands/runs.js'
import {commandSetup} from './commands/setup.js'
import {commandSkills} from './commands/skills.js'
import {commandSource} from './commands/source.js'
import {
  WORKSPACE_PUBLIC_SUBCOMMANDS,
  commandWorkspace,
  commandWorkspaceInternal,
} from './commands/workspace.js'

export {usage} from './cli/usage.js'
export {commandGraph} from './commands/graph.js'
export {interventionOpsFromArgs} from './commands/intervention.js'
export {commandMemory} from './commands/memory.js'
export {commandOrg} from './commands/org.js'
export {buildAnimationRetargetRequest, buildRigCreateOptions} from './commands/rigAnimate.js'
export {type RunsUploadArgs, parseRunsUploadArgs, runsUploadDryRunReport, runsUploadSummary} from './commands/runs.js'
export {commandSetup} from './commands/setup.js'
export {commandSkills} from './commands/skills.js'

const run = async (): Promise<void> => {
  // Local only: before the skill sync and the update check, and without a login.
  // Only `agent dev`: every other `agent` command takes the usual path below.
  if (argv[2] === 'agent' && argv[3] === 'dev') {
    await commandAgentDev(argv.slice(4))
    return
  }
  const parsed = parseArgs(argv.slice(2))
  if (hasFlag(parsed.flags, 'version')) {
    stdout.write(`${await cliVersion()}\n`)
    return
  }
  if (hasFlag(parsed.flags, 'help') || parsed.positionals.length === 0) {
    stdout.write(usage)
    return
  }

  const [command, subcommand] = parsed.positionals
  // Never let an unsupported estimate silently fall through to a paid command.
  if (
    hasFlag(parsed.flags, 'estimate') &&
    !(command === 'models' && (subcommand === 'list' || subcommand === 'get')) &&
    !(command === 'production' && subcommand === 'run' && hasFlag(parsed.flags, 'image'))
  ) throw new Error('--estimate is supported for models list, models get and production run --image only.')
  const trialWorkspace = await guardTrialSpend(parsed.positionals, parsed.flags)
  if (trialWorkspace && !hasFlag(parsed.flags, 'workspace')) {
    // `agent` parses argv itself, so both carry it.
    parsed.flags.workspace = trialWorkspace
    argv.push('--workspace', trialWorkspace)
  }
  if (command !== 'init') await syncInstalledSkill()
  if (!['update', 'hooks', 'env'].includes(command ?? ''))
    await noticeUpdate(parsed.flags)
  const offerInput = {command, subcommand, flags: parsed.flags}
  const offered = await offerAssetHubSkill(offerInput)
  // Only after a command that worked, and not right after a no to the first offer.
  const offerTeam = async () => {
    if (!process.exitCode && offered !== 'declined') await offerTeamSkill(offerInput)
  }
  if (command === 'init') {
    if (subcommand)
      throw new Error(
        `Use init [--agent ${AGENT_IDS.join('|')}] [--project] [--dry-run]`,
      )
    // Kept for existing scripts: agent wiring only, as before, through setup's steps.
    stderr.write(
      '`assethub init` is deprecated and will be removed in a later version; use `assethub setup` (or `assethub setup --only mcp,skills` for agent wiring only).\n',
    )
    await commandSetup(
      {...parsed.flags, json: true, yes: true},
      installSessionHooks,
      {
        skip: [
          'login',
          'workspace',
          'auto-update',
          'app-env',
          'hook',
          'doctor',
        ],
      },
    )
    return
  }
  if (command === 'mcp') {
    await commandMcp(subcommand, parsed.positionals, parsed.flags)
    return
  }
  if (command === 'update') {
    await commandUpdate(parsed.flags)
    return
  }
  // composer run has its own --whole-guide / --whole-guide-mesh.
  const assemblyFlags = ['part-count', 'assembly-experiment', 'garment-fit']
  if (!(command === 'composer' && subcommand === 'run')) assemblyFlags.push('whole-guide', 'whole-guide-mesh')
  if (
    assemblyFlags.some(flag => hasFlag(parsed.flags, flag)) &&
    !((command === 'production' && ['analyze', 'batch'].includes(subcommand ?? '')) ||
      (command === 'parts' && ['split', 'compare'].includes(subcommand ?? '')))
  )
    throw new Error('--assembly-experiment, --garment-fit and --part-count are supported by production analyze/batch and parts split/compare only')
  if (command === 'doctor') {
    await commandDoctor(parsed.flags)
    return
  }
  if (command === 'project') {
    await commandProject(subcommand, parsed.positionals, parsed.flags)
    return
  }
  if (command === 'workspace') {
    if (WORKSPACE_PUBLIC_SUBCOMMANDS.includes(subcommand ?? '')) {
      await commandWorkspace(subcommand, parsed.positionals, parsed.flags)
      await offerTeam()
      return
    }
    await commandWorkspaceInternal(parsed.flags)
    return
  }
  if (command === 'setup') {
    await commandSetup(parsed.flags, installSessionHooks)
    await rememberSkillOptOut(parsed.flags)
    await offerTeam()
    return
  }
  if (command === 'env') {
    await commandEnv(subcommand, parsed.flags)
    return
  }
  if (command === 'hooks') {
    // hooks parses its own flags: `save` reads the Claude Code hook JSON on stdin.
    const code = await runHooksCommand(argv.slice(3))
    if (code !== 0) process.exitCode = code
    return
  }
  if (command === 'agent') {
    // Parses its own flags and owns its exit codes (`wait`: 0, 2, 3).
    process.exitCode =
      subcommand === 'bench' && argv[3] === 'bench'
        ? await runBenchCommand(argv.slice(4))
        : await runAgentCommand(argv.slice(3))
    return
  }
  if (command === 'auth') {
    await commandAuth(subcommand, parsed.flags)
    await offerTeam()
    return
  }

  if (command === 'autopilot') {
    throw new Error(
      'The experimental autopilot demo requires the AssetHub monorepo with @assethub/autopilot-core installed. Standalone project workflow commands are available without it.',
    )
  }

  const ctx = await createContext(parsed.flags, argv.slice(2))
  switch (command) {
    case 'api':
      await commandApi(subcommand, parsed.positionals, ctx)
      return
    case 'composer':
      await commandComposer(subcommand, ctx)
      return
    case 'language':
      await commandLanguage(subcommand, ctx)
      return
    case 'moodboard':
      await commandMoodboard(subcommand, parsed.positionals, ctx)
      return
    case 'canvas':
      await commandCanvas(subcommand, parsed.positionals, ctx)
      return
    case 'graph':
      await commandGraph(subcommand, parsed.positionals, ctx)
      return
    case 'feedback':
      await commandFeedback(subcommand, parsed.positionals, ctx)
      return
    case 'evaluations':
      await commandEvaluations(subcommand, parsed.positionals, ctx)
      return
    case 'evaluate':
      if (subcommand !== 'list')
        throw new Error(
          'Server evaluators are capability-gated. Use evaluate list, or evaluations submit for external agent reports.',
        )
      print((await ctx.client.v2.getCapabilities()).evaluators)
      return
    case 'capabilities':
      print(await ctx.client.v2.getCapabilities())
      return
    case 'models':
      await commandModels(subcommand, parsed.positionals, ctx)
      return
    case 'files':
      await commandFiles(subcommand, parsed.positionals, ctx)
      return
    case 'source':
      await commandSource(subcommand, ctx)
      return
    case 'image':
      await commandImage(subcommand, ctx)
      return
    case 'mesh':
      await commandMesh(subcommand, parsed.positionals, ctx)
      return
    case 'rig':
      await commandRig(subcommand, ctx)
      return
    case 'animate':
      await commandAnimate(subcommand, ctx)
      return
    case 'jobs':
      await commandJobs(subcommand, parsed.positionals, ctx)
      return
    case 'production':
      await commandProduction(subcommand, parsed.positionals, ctx)
      return
    case 'mesh-review':
      await commandMeshReview(subcommand, parsed.positionals, ctx)
      return
    case 'runs':
      await commandRuns(subcommand, parsed.positionals, ctx)
      return
    case 'memory':
      await commandMemory(subcommand, parsed.positionals, ctx)
      return
    case 'skills':
      await commandSkills(subcommand, parsed.positionals, ctx)
      return
    case 'org':
      await commandOrg(subcommand, parsed.positionals, ctx)
      return
    case 'parts':
      await commandParts(subcommand, ctx)
      return
    default:
      throw new Error(`Unknown command: ${command}`)
  }
}

const isMainModule = (() => {
  const entry = argv[1]
  if (entry == null) return false
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(entry)
  } catch {
    return false
  }
})()

if (isMainModule) {
  trustSystemCertificates(tls)
  process.on('SIGINT', () => {
    if (abortActiveLocalMeshReview() || stopActiveAgentDev()) return
    print({
      error: {
        code: 'INTERRUPTED',
        message: 'Client interrupted; server execution continues',
      },
      ...activeExecution,
    })
    exit(130)
  })
  run().catch((error: unknown) => {
    const notAvailable = isFeatureNotAvailableError(error)
    const credit = creditFailure(error)
    if (credit) {
      stderr.write(`${credit.code}: ${credit.message}\n`)
    } else if (notAvailable) {
      stderr.write(
        `${FEATURE_NOT_AVAILABLE_MESSAGE} (${describeError(error)})\n`,
      )
    } else if (error instanceof AssetHubApiError) {
      stderr.write(
        `AssetHub API error [${error.status}] ${error.code}: ${error.message}\n`,
      )
    } else if (error instanceof Error) {
      stderr.write(`${describeError(error)}\n`)
    } else {
      stderr.write(`${String(error)}\n`)
    }
    print({
      error: credit ?? {
        code:
          error instanceof AssetHubApiError ||
          error instanceof WorkspaceClientError
            ? error.code
            : error instanceof CliExecutionError && error.exitCode === 3
              ? 'WAIT_TIMEOUT'
              : 'CLI_ERROR',
        message: notAvailable
          ? FEATURE_NOT_AVAILABLE_MESSAGE
          : describeError(error),
      },
      runId:
        error instanceof CliExecutionError
          ? error.runId
          : activeExecution.runId,
      operationId:
        error instanceof CliExecutionError
          ? error.operationId
          : activeExecution.operationId,
      execution:
        error instanceof CliExecutionError
          ? error.execution
          : activeExecution.execution,
    })
    exit(
      error instanceof CliExecutionError
        ? error.exitCode
        : error instanceof AssetHubApiError &&
            error.status >= 500 &&
            error.code !== 'CANVAS_EXECUTION_UNAVAILABLE' &&
            error.code !== 'EVALUATOR_UNAVAILABLE'
          ? 1
          : 2,
    )
  })
}
