import {activeExecution} from '../execution.js'
import {
  submitProductionFeedback,
  traceProductionFeedback,
} from '../productionFeedback.js'
import type {EvaluationReport} from '@assethub/api-client'
import {randomUUID} from 'node:crypto'
import {
  getFlag,
  getFlagValues,
  hasFlag,
  pageOptions,
  print,
  readJsonArgument,
  requireFlag,
  requirePositional,
} from '../cli/args.js'
import {canvasForRead} from '../cli/productionWatch.js'
import type {CommandContext} from '../cli/types.js'

export const commandEvaluations = async (
  subcommand: string | undefined,
  positionals: string[],
  ctx: CommandContext,
) => {
  if (subcommand === 'get') {
    print(
      await ctx.client.v2.getEvaluation(
        requirePositional(positionals, 2, 'evaluation-id'),
      ),
    )
    return
  }
  const {canvas} = await canvasForRead(ctx)
  if (subcommand === 'list') {
    print(
      await ctx.client.v2.listEvaluations({
        ...pageOptions(ctx.flags),
        canvasId: canvas.id,
        artifactId: getFlag(ctx.flags, 'artifact'),
      }),
    )
    return
  }
  if (subcommand !== 'submit')
    throw new Error('Use evaluations submit|list|get')
  const reportArg = requireFlag(ctx.flags, 'report')
  const report = await readJsonArgument(
    reportArg.startsWith('{') || reportArg.startsWith('@')
      ? reportArg
      : `@${reportArg}`,
    '--report',
  )
  const clientOperationId = getFlag(ctx.flags, 'operation-id') ?? randomUUID()
  activeExecution.operationId = clientOperationId
  const evaluation = await ctx.client.v2.submitEvaluation(
    {
      canvasId: canvas.id,
      clientOperationId,
      artifactId: requireFlag(ctx.flags, 'artifact'),
      runId: getFlag(ctx.flags, 'run'),
      referenceAssetIds: [
        ...new Set([
          ...getFlagValues(ctx.flags, 'reference'),
          ...(Array.isArray(report.referenceAssetIds)
            ? report.referenceAssetIds.filter(
                (id): id is string => typeof id === 'string',
              )
            : []),
        ]),
      ],
      evaluator: {
        name: getFlag(ctx.flags, 'agent') ?? 'external-agent',
        version: getFlag(ctx.flags, 'evaluator-version'),
      },
      report: report as EvaluationReport,
    },
    {idempotencyKey: clientOperationId},
  )
  print(evaluation)
  if (hasFlag(ctx.flags, 'require-pass'))
    process.exitCode =
      evaluation.report.verdict === 'pass'
        ? 0
        : evaluation.report.verdict === 'fail'
          ? 1
          : 3
}

export const commandFeedback = async (
  subcommand: string | undefined,
  positionals: string[],
  ctx: CommandContext,
): Promise<void> => {
  if (subcommand === 'trace') {
    print(await traceProductionFeedback(
      ctx.client, requirePositional(positionals, 2, 'evaluation-id'),
      hasFlag(ctx.flags, 'order') ? requireFlag(ctx.flags, 'order') : undefined,
      hasFlag(ctx.flags, 'control-order') ? requireFlag(ctx.flags, 'control-order') : undefined,
    ))
    return
  }
  if (subcommand !== 'submit') throw new Error('Use feedback submit or trace')
  const operationId = requireFlag(ctx.flags, 'operation-id')
  const input = await readJsonArgument(requireFlag(ctx.flags, 'input-json'), '--input-json')
  activeExecution.operationId = operationId
  print(await submitProductionFeedback(ctx.client, input, operationId))
  return
}
