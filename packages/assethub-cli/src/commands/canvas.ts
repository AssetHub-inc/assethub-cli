import {resolveCanvasSelection, saveCanvasSelection} from '../canvas.js'
import {importCanvasAssetWithState} from '../canvasAssetImport.js'
import {writeCanvasComparison} from '../canvasComparison.js'
import {downloadCanvas} from '../canvasDownload.js'
import type {CanvasLayoutInput} from '@assethub/api-client'
import {randomUUID} from 'node:crypto'
import {mkdir, writeFile} from 'node:fs/promises'
import {dirname, resolve} from 'node:path'
import {stdout} from 'node:process'
import {
  assertFlagHasValue,
  execFileAsync,
  getContentTypeFlag,
  getFlag,
  getSourceResourceIdFlag,
  pageOptions,
  parseNonNegativeIntegerFlag,
  print,
  readJsonArgument,
  requireFlag,
  requirePositional,
} from '../cli/args.js'
import {canvasForRead, selectedCanvasId, stateOptions} from '../cli/productionWatch.js'
import {sourceInputCount} from '../cli/sourceJson.js'
import type {CommandContext} from '../cli/types.js'

export const commandCanvas = async (
  subcommand: string | undefined,
  positionals: string[],
  ctx: CommandContext,
) => {
  if (subcommand === 'graph-id') {
    const canvasId = Number(requirePositional(positionals, 2, 'canvas-id'))
    print(await ctx.client.v2.getCanvasGraphIds(canvasId))
    return
  }
  if (subcommand === 'nodes') {
    const {canvas} = await canvasForRead(ctx)
    print(await ctx.client.v2.listCanvasNodes(canvas.id))
    return
  }
  if (subcommand === 'download') {
    const outDir = requireFlag(ctx.flags, 'out-dir')
    const {canvas} = await canvasForRead(ctx)
    const mesh = getFlag(ctx.flags, 'mesh')
    if (mesh && !/^mesh_[1-9]\d*$/.test(mesh))
      throw new Error('--mesh must be a mesh_<id> asset ID')
    const result = await downloadCanvas({
      client: ctx.client,
      canvasId: canvas.id,
      mesh,
      outDir,
      progress: message => process.stderr.write(`${message}\n`),
    })
    print(result)
    process.exitCode = result.exitCode
    return
  }
  if (
    subcommand === 'context' ||
    subcommand === 'import' ||
    subcommand === 'compare' ||
    subcommand === 'layout'
  ) {
    const {canvas} = await canvasForRead(ctx)
    if (subcommand === 'context') {
      const action = positionals[2]
      if (action !== 'get' && action !== 'put')
        throw new Error('Use canvas context get|put')
      const result =
        action === 'get'
          ? await ctx.client.v2.getCanvasContext(canvas.id)
          : await ctx.client.v2.putCanvasContext(canvas.id, {
              document: await readJsonArgument(
                `@${requireFlag(ctx.flags, 'file')}`,
                '--file',
              ),
              expectedVersion: parseNonNegativeIntegerFlag(
                ctx.flags,
                'if-version',
              ),
            })
      const out = getFlag(ctx.flags, 'out')
      if (out) {
        await mkdir(dirname(resolve(out)), {recursive: true})
        await writeFile(
          resolve(out),
          JSON.stringify(result.projectContext.document, null, 2) + '\n',
          {mode: 0o600},
        )
      }
      print(result)
    } else if (subcommand === 'layout') {
      const input = await readJsonArgument(
        requireFlag(ctx.flags, 'input-json'),
        '--input-json',
      )
      print(
        await ctx.client.v2.appendCanvasLayout(
          canvas.id,
          input as CanvasLayoutInput,
        ),
      )
    } else if (subcommand === 'import') {
      const filePath = getFlag(ctx.flags, 'file')
      const uploadId = getFlag(ctx.flags, 'upload-id')
      const resourceId = getSourceResourceIdFlag(ctx.flags)
      if (
        [filePath, uploadId, resourceId].filter(value => value != null)
          .length !== 1 ||
        sourceInputCount(ctx.flags) > (uploadId == null ? 1 : 0)
      )
        throw new Error(
          'Provide exactly one of --file, --resource-id, or --upload-id',
        )
      print(
        await importCanvasAssetWithState({
          client: ctx.client,
          baseUrl: ctx.client.baseUrl,
          ownerId: canvas.ownerId,
          canvasId: canvas.id,
          stateDir: stateOptions(ctx).stateDir,
          name: getFlag(ctx.flags, 'name'),
          ...(filePath != null
            ? {
                filePath: assertFlagHasValue(filePath, '--file <image>'),
                contentType: getContentTypeFlag(ctx.flags),
              }
            : {
                source:
                  uploadId != null
                    ? {
                        uploadId: assertFlagHasValue(
                          uploadId,
                          '--upload-id <id>',
                        ),
                      }
                    : {
                        resourceId: assertFlagHasValue(
                          resourceId!,
                          '--resource-id <id>',
                        ),
                      },
              }),
        }),
      )
    } else {
      print(
        await writeCanvasComparison({
          client: ctx.client,
          canvasId: canvas.id,
          sourceId: requireFlag(ctx.flags, 'source-id'),
          assetId: requireFlag(ctx.flags, 'asset-id'),
          out: requireFlag(ctx.flags, 'out'),
          title: getFlag(ctx.flags, 'title'),
        }),
      )
    }
    return
  }
  if (subcommand === 'list') {
    print(await ctx.client.v2.listCanvases(pageOptions(ctx.flags)))
    return
  }
  const capabilities = await ctx.client.v2.getCapabilities()
  if (capabilities.executionContext.status !== 'available')
    throw new Error('Canvas execution history unavailable')
  const scope = {
    ...stateOptions(ctx),
    baseUrl: ctx.client.baseUrl,
    ownerId: capabilities.ownerId,
  }
  if (subcommand === 'create') {
    const canvas = await ctx.client.v2.createCanvas(
      {name: getFlag(ctx.flags, 'name') ?? 'Agent canvas'},
      {idempotencyKey: getFlag(ctx.flags, 'operation-id') ?? randomUUID()},
    )
    await saveCanvasSelection(scope, canvas.id)
    print(canvas)
    return
  }
  if (!['get', 'use', 'open'].includes(subcommand ?? ''))
    throw new Error('Use canvas create|list|get|use|open')
  const id =
    positionals[2] == null
      ? selectedCanvasId(ctx.flags)
      : Number(positionals[2])
  const canvas = await resolveCanvasSelection({
    ...scope,
    canvasId: id,
    create: false,
  })
  if (subcommand === 'use') await saveCanvasSelection(scope, canvas.id)
  if (subcommand === 'open' && stdout.isTTY) {
    const url = canvas.url
    await execFileAsync(
      process.platform === 'darwin'
        ? 'open'
        : process.platform === 'win32'
          ? 'rundll32'
          : 'xdg-open',
      process.platform === 'win32'
        ? ['url.dll,FileProtocolHandler', url]
        : [url],
    )
  }
  print(canvas)
}
