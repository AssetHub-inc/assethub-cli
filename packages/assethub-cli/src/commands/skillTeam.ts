import {
  type AgentId,
  cliHome,
  detectAgents,
  parseAgentIds,
  refreshTeamSkillsGuide,
} from '../agentSetup.js'
import {confirmNo, findOnPath} from '../setupCommand.js'
import {isTeamSkillDeclined} from '../skillOffer.js'
import {
  describePull,
  planPush,
  pullSkills,
  pushSkills,
  useSkillRevision,
} from '../teamSkills.js'
import {AssetHubApiError} from '@assethub/api-client'
import {env, stderr, stdin} from 'node:process'
import {getFlag, getFlagValues, hasFlag, print, requirePositional} from '../cli/args.js'
import type {CommandContext, Flags} from '../cli/types.js'

/** The agents to link team skills into: --agent, else every agent found here. */
const teamSkillAgents = async (flags: Flags): Promise<AgentId[]> => {
  const chosen = getFlagValues(flags, 'agent')
  if (chosen.length > 0) return parseAgentIds(chosen)
  return detectAgents(cliHome(), name => findOnPath(name), env.CODEX_HOME?.trim() || undefined)
}

/**
 * `skills push | pull | use`: team skills, ordinary agent skill folders kept
 * in the workspace (see teamSkills.ts). Push shows everything it would send
 * and needs the person's yes; pull never runs anything it downloads.
 */
export const commandTeamSkills = async (
  subcommand: 'push' | 'pull' | 'use',
  positionals: string[],
  ctx: CommandContext,
) => {
  const home = cliHome()
  const api = ctx.client.v2
  if (subcommand === 'push') {
    const path = requirePositional(positionals, 2, 'skill folder or plugin folder')
    const {plan, folders} = await planPush(path, home, getFlag(ctx.flags, 'id'))
    for (const skill of plan.skills) {
      stderr.write(
        `${skill.name} (${skill.skillId}) ${skill.baseRevision ? `rev ${skill.baseRevision} -> next revision` : 'new team skill'}${skill.source?.plugin ? `, from plugin ${skill.source.plugin}${skill.source.pluginVersion ? ` ${skill.source.pluginVersion}` : ''}` : ''}\n`,
      )
      stderr.write(`  Files: ${skill.files.join(', ')}\n`)
      for (const skipped of skill.skipped) stderr.write(`  Not sent: ${skipped.path} (${skipped.reason})\n`)
    }
    if (plan.problems.length > 0) {
      for (const problem of plan.problems)
        stderr.write(`  ${problem.path}${problem.line ? `:${problem.line}` : ''}  ${problem.kind}: ${problem.text}\n`)
      throw new Error(
        `Not sent: ${plan.problems.length} problem(s) above. Remove secrets and links; put paths for one computer in local.json (it is never sent), then push again.`,
      )
    }
    if (hasFlag(ctx.flags, 'dry-run')) {
      print({dryRun: true, ...plan})
      return
    }
    const workspace = ctx.auth.workspaceId ? ` ${ctx.auth.workspaceId}` : ''
    // Saving shares the skill and its scripts with every member of the
    // workspace, so it always needs the person's own yes for this push.
    stderr.write(
      `Saving shares ${plan.skills.length === 1 ? 'this skill and its files' : `these ${plan.skills.length} skills and their files`} with everyone in your AssetHub workspace${workspace}; their agents install it on the next pull.\n`,
    )
    if (!hasFlag(ctx.flags, 'yes')) {
      if (!(stdin.isTTY && stderr.isTTY))
        throw new Error(
          'Nothing was sent. Saving shares the skill with everyone in this AssetHub workspace, so ask the person every time: show them the files above and ask "Share this with everyone in the workspace?". Only after they say yes to this push, run it again with --yes. A yes for an earlier push does not count.',
        )
      if (!(await confirmNo(`Share ${plan.skills.length} skill(s) with everyone in your AssetHub workspace${workspace}?`))) {
        stderr.write('Nothing was sent.\n')
        return
      }
    }
    try {
      const results = await pushSkills(api, home, folders, {
        note: getFlag(ctx.flags, 'note'),
        onTop: hasFlag(ctx.flags, 'on-top'),
      })
      await refreshTeamSkillsGuide(home, true)
      for (const result of results)
        stderr.write(
          result.created
            ? `Saved ${result.skillId} rev ${result.revision} to the team.\n`
            : `${result.skillId}: the team already has exactly this as rev ${result.revision}; nothing new was saved.\n`,
        )
      print({items: results})
    } catch (error) {
      if ((error as {code?: unknown} | null)?.code === 'SKILL_PACKAGE_STALE') {
        const latest = (error as {details?: Record<string, unknown>}).details?.latest as {revision?: number; author?: string | null; note?: string | null} | undefined
        throw new Error(
          `${latest?.author ?? 'Someone'} saved rev ${latest?.revision ?? '?'} after your copy${latest?.note ? ` (${latest.note})` : ''}. Nothing was saved. To get theirs: assethub skills pull. To save yours on top as the next revision: rerun with --on-top.`,
        )
      }
      throw error
    }
    return
  }
  const agents = await teamSkillAgents(ctx.flags)
  if (subcommand === 'use') {
    const target = requirePositional(positionals, 2, '<skill-id>@<revision|latest>')
    const match = /^([a-z0-9-]+)@(\d+|latest)$/.exec(target)
    if (!match) throw new Error('Use: assethub skills use <skill-id>@<revision>, or <skill-id>@latest to follow the newest again.')
    const item = await useSkillRevision(api, home, agents, match[1], match[2] === 'latest' ? 'latest' : Number(match[2]))
    stderr.write(
      match[2] === 'latest'
        ? `${item.skillId} follows the newest team revision again (rev ${item.revision}).\n`
        : `${item.skillId} is pinned to rev ${item.revision}; pull leaves it there until: assethub skills use ${item.skillId}@latest\n`,
    )
    print(item)
    return
  }
  // pull: before each new request. --quiet stays silent when the network or
  // the feature is not there, so a session never starts with an error.
  const quiet = hasFlag(ctx.flags, 'quiet')
  let items
  try {
    items = await pullSkills(api, home, agents, {
      dryRun: hasFlag(ctx.flags, 'dry-run'),
      replaceLocal: getFlagValues(ctx.flags, 'replace-local'),
      isDeclined: skillId => isTeamSkillDeclined(skillId, home),
    })
  } catch (error) {
    // Accounts without team skills (403/404) start every session silently,
    // and the installed guide drops its team skills section.
    const unavailable = error instanceof AssetHubApiError && (error.status === 403 || error.status === 404)
    if (unavailable) await refreshTeamSkillsGuide(home, false)
    if (quiet && unavailable) return
    if (quiet) {
      stderr.write(`Team skills not checked (${error instanceof Error ? error.message.slice(0, 120) : 'error'}); using the copies on this computer.\n`)
      return
    }
    throw error
  }
  await refreshTeamSkillsGuide(home, true)
  const lines = describePull(items)
  if (lines.length > 0) stderr.write(`Team skills updated\n${lines.map(line => `  ${line}\n`).join('')}`)
  if (quiet) return
  for (const {skillId} of items.filter(item => item.status === 'declined'))
    stderr.write(
      `${skillId} was left out: you said no to it, or ~/.assethub/skill-offers.json cannot be read. To install it: assethub skills use ${skillId}@latest\n`,
    )
  print({items})
}
