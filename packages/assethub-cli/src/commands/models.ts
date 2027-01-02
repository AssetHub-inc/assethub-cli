import {routingComparisonExitCode, runModelRoutingCommand} from '../modelRouting.js'
import {creditSnapshot, modelEstimate} from '../cli/credits.js'
import {stderr} from 'node:process'
import {
  getFlag,
  hasFlag,
  parsePositiveIntegerFlag,
  print,
  readJsonArgument,
  requireFlag,
  requirePositional,
} from '../cli/args.js'
import type {CommandContext} from '../cli/types.js'

const priceNote = 'One default unit per model. Options, batch size and other stages can change the cost. Plan access is checked separately.'

export const commandModels = async (
  subcommand: string | undefined,
  positionals: string[],
  ctx: CommandContext,
): Promise<void> => {
  const estimate = hasFlag(ctx.flags, 'estimate')
  if (subcommand === 'list' && estimate && hasFlag(ctx.flags, 'ids-only'))
    throw new Error('Choose --estimate or --ids-only.')
  if (subcommand === 'list') {
    const domain = getFlag(ctx.flags, 'domain')
    const limit =
      getFlag(ctx.flags, 'limit') == null
        ? undefined
        : parsePositiveIntegerFlag(ctx.flags, 'limit', 1)
    const models = (await ctx.client.v2.listModels())
      .filter(model => domain == null || model.domain === domain)
      .slice(0, limit)
    if (estimate) {
      const balance = await creditSnapshot(ctx.client)
      print({balance, note: priceNote, models: models.map(model => modelEstimate(model, balance.availableCredits))})
    } else {
      print({models: hasFlag(ctx.flags, 'ids-only') ? models.map(model => model.id) : models})
    }
    return
  }

  if (subcommand === 'get') {
    const modelId = requirePositional(positionals, 2, 'model-id')
    const model = await ctx.client.v2.getModel(modelId)
    if (estimate) {
      const balance = await creditSnapshot(ctx.client)
      print({balance, note: priceNote, model: modelEstimate(model, balance.availableCredits)})
    } else {
      print({model})
    }
    return
  }

  if (subcommand && ['routing', 'apply', 'set', 'rollback', 'compare', 'comparison'].includes(subcommand)) {
    if (hasFlag(ctx.flags, 'preset') && subcommand !== 'apply')
      throw new Error('--preset is only supported for models apply')
    const input = subcommand === 'compare' || (subcommand === 'apply' && hasFlag(ctx.flags, 'input-json'))
      ? await readJsonArgument(requireFlag(ctx.flags, 'input-json'), '--input-json')
      : undefined
    const result = await runModelRoutingCommand({
      client: ctx.client,
      command: subcommand,
      input,
      preset: getFlag(ctx.flags, 'preset'),
      role: subcommand === 'set' ? requirePositional(positionals, 2, 'role') : undefined,
      model: subcommand === 'set' ? requirePositional(positionals, 3, 'model-id|default') : undefined,
      dryRun: hasFlag(ctx.flags, 'dry-run'),
      id: subcommand === 'comparison' ? requirePositional(positionals, 2, 'id') : undefined,
      beforeSubmit: ({id, credits}) => stderr.write(`Comparison ${id}: ${credits} native credits total for two arms. Provider text/vision comparison; finished mesh quality is unverified. Reuse the same ID and input after an uncertain response.\n`),
    })
    if (subcommand === 'compare' || subcommand === 'comparison')
      process.exitCode = routingComparisonExitCode(result)
    print(result)
    return
  }

  throw new Error('Unknown models command. Use models list|get|routing|apply|set|rollback|compare|comparison.')

}
