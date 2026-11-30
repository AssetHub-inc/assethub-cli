import {activeExecution} from '../execution.js'
import {
  AssetHubApiError,
  callApiOperation,
  describeApiOperation,
  discoverApiOperations,
  searchApiOperations,
} from '@assethub/api-client'
import {getFlag, print, readJsonArgument, requirePositional} from '../cli/args.js'
import type {CommandContext} from '../cli/types.js'

export const commandApi = async (
  subcommand: string | undefined,
  positionals: string[],
  ctx: CommandContext,
) => {
  if (!['search', 'describe', 'call'].includes(subcommand ?? ''))
    throw new Error(
      'Use api search|describe|call. Mutations require --operation-id.',
    )
  const discovery = await discoverApiOperations(ctx.client)
  if (subcommand === 'search') {
    print({
      operations: searchApiOperations(
        discovery.catalog,
        positionals.slice(2).join(' '),
      ),
    })
    return
  }
  const operation = requirePositional(positionals, 2, 'operation')
  if (subcommand === 'describe') {
    const found = discovery.catalog.get(operation)
    if (!found) throw new Error('Unknown operation. Use api search first.')
    print(
      describeApiOperation(
        found,
        discovery.specs[found.path.startsWith('/api/v1/') ? 'v1' : 'v2'],
      ),
    )
    return
  }
  const pathJson = getFlag(ctx.flags, 'path-json')
  const queryJson = getFlag(ctx.flags, 'query-json')
  const bodyJson = getFlag(ctx.flags, 'input-json')
  const operationId = getFlag(ctx.flags, 'operation-id')
  activeExecution.operationId = operationId
  try {
    print(
      await callApiOperation(ctx.client, discovery, {
        operation,
        operationId,
        path: pathJson
          ? ((await readJsonArgument(pathJson, '--path-json')) as Record<
              string,
              string
            >)
          : undefined,
        query: queryJson
          ? ((await readJsonArgument(queryJson, '--query-json')) as Record<
              string,
              string | number | boolean
            >)
          : undefined,
        body: bodyJson
          ? await readJsonArgument(bodyJson, '--input-json')
          : undefined,
      }),
    )
  } catch (error) {
    if (error instanceof AssetHubApiError && error.runId)
      activeExecution.runId = error.runId
    throw error
  }
}
