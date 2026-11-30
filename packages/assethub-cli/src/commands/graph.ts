import {buildGraphTimeline} from '../graphTimeline.js'
import {mkdir, writeFile} from 'node:fs/promises'
import {dirname, resolve} from 'node:path'
import {
  getFlag,
  hasFlag,
  pageOptions,
  parseEnumFlag,
  parseNonNegativeIntegerFlag,
  parsePositiveIntegerFlag,
  print,
  requireFlag,
  requirePositional,
} from '../cli/args.js'
import {runInternalCommand} from '../cli/internalApi.js'
import {canvasForRead} from '../cli/productionWatch.js'
import type {CommandContext} from '../cli/types.js'
import {runExportCanvas} from './graphExport.js'

export const commandGraph = async (
  subcommand: string | undefined,
  positionals: string[],
  ctx: CommandContext,
) => {
  if (subcommand === 'export-canvas') {
    await runInternalCommand(() => runExportCanvas(ctx))
    return
  }
  // Memorized-graph reads: the same store the Skill Builder agent's own tools
  // read, distinct from `graph show|lineage|export` below (the
  // authority/generated store via getGraph/getCanvasGraph).
  if (subcommand === 'snapshot') {
    const id = requirePositional(positionals, 2, 'graph-id')
    print(
      await ctx.client.v2.getGraphSnapshot(id, {
        offset: parseNonNegativeIntegerFlag(ctx.flags, 'offset'),
        limit: parsePositiveIntegerFlag(ctx.flags, 'limit', 80),
      }),
    )
    return
  }
  if (subcommand === 'node') {
    const id = requirePositional(positionals, 2, 'graph-id')
    const nodeId = requirePositional(positionals, 3, 'node-id')
    print(await ctx.client.v2.getGraphNode(id, nodeId))
    return
  }
  if (subcommand === 'image') {
    const id = requirePositional(positionals, 2, 'graph-id')
    const nodeId = requirePositional(positionals, 3, 'node-id')
    const image = await ctx.client.v2.getGraphNodeImage(id, nodeId)
    const out = getFlag(ctx.flags, 'out')
    if (out) {
      await mkdir(dirname(resolve(out)), {recursive: true})
      await writeFile(resolve(out), Buffer.from(image.data, 'base64'))
      print({
        mediaType: image.mediaType,
        bytes: image.bytes,
        path: resolve(out),
      })
      return
    }
    // Without --out, print the metadata WITHOUT the base64 blob: a megabyte
    // of base64 in a terminal is not a result.
    print({mediaType: image.mediaType, bytes: image.bytes})
    return
  }
  const graphId = getFlag(ctx.flags, 'graph')
  if (getFlag(ctx.flags, 'source') && !graphId)
    throw new Error('--source requires --graph')
  if (graphId && getFlag(ctx.flags, 'canvas'))
    throw new Error('cannot combine --graph and --canvas')
  if (subcommand === 'list') {
    print(await ctx.client.v2.listGraphs(pageOptions(ctx.flags)))
    return
  }
  if (!['show', 'lineage', 'export', 'timeline'].includes(subcommand ?? ''))
    throw new Error('Use graph list|show|lineage|export|timeline')

  const direction = getFlag(ctx.flags, 'direction') ?? 'both'
  if (!['ancestors', 'descendants', 'both'].includes(direction))
    throw new Error('--direction must be ancestors, descendants, or both')
  const artifactId =
    subcommand === 'lineage'
      ? requireFlag(ctx.flags, 'artifact')
      : getFlag(ctx.flags, 'artifact')
  const graph = graphId
    ? await ctx.client.v2.getGraph(graphId, {
        source: parseEnumFlag(ctx.flags, 'source', [
          'generated',
          'upload',
        ] as const),
        artifactId,
        direction: direction as 'ancestors' | 'descendants' | 'both',
        depth: parsePositiveIntegerFlag(ctx.flags, 'depth', 5),
      })
    : await (async () => {
        const {canvas} = await canvasForRead(ctx)
        return ctx.client.v2.getCanvasGraph(canvas.id, {
          artifactId,
          direction: direction as 'ancestors' | 'descendants' | 'both',
          depth: parsePositiveIntegerFlag(ctx.flags, 'depth', 5),
        })
      })()
  if (
    (subcommand === 'export' ||
      subcommand === 'timeline' ||
      getFlag(ctx.flags, 'out')) &&
    graph.truncated &&
    !hasFlag(ctx.flags, 'allow-truncated')
  )
    throw new Error(
      'Graph exceeds export bounds; narrow with --artifact or explicitly use --allow-truncated',
    )
  if (subcommand === 'timeline') {
    print({
      graphId: graph.graphId,
      revision: graph.revision,
      truncated: graph.truncated,
      ...buildGraphTimeline(graph.nodes),
    })
    return
  }
  const out = getFlag(ctx.flags, 'out')
  if (out) {
    await writeFile(resolve(out), JSON.stringify(graph, null, 2) + '\n', {
      mode: 0o600,
    })
    print({
      path: resolve(out),
      revision: graph.revision,
      truncated: graph.truncated,
    })
  } else print(graph)
}
