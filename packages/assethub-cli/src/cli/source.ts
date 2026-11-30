import {
  type ExecutionContext,
  type FileMediaType,
  type Source,
  createAssetHubClient,
} from '@assethub/api-client'
import {unlink} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {basename, join} from 'node:path'
import {
  assertFlagHasValue,
  defaultFileNameForMediaType,
  execFileAsync,
  getContentTypeFlag,
  getFlag,
  getSourceResourceIdFlag,
  getSourceUrlFlag,
  hasFlag,
  parseJsonValue,
  readStdin,
  readStdinBlob,
  requireFlag,
} from './args.js'
import {
  ensureFileNameExtension,
  isNonspecificContentType,
  parseFileRef,
  readBlob,
  resolveUploadContentType,
} from './blob.js'
import {
  descriptorFromBase64,
  descriptorFromDataUri,
  exactlyOneSourceMessage,
  missingSourceMessage,
  readSourceJsonFlag,
  sourceDescriptorFromJson,
  sourceInputCount,
} from './sourceJson.js'
import type {
  CommandContext,
  Flags,
  ProductionAnalyzeSourceInput,
  SourceDescriptor,
} from './types.js'

const readClipboardImage = async (): Promise<Blob> => {
  const filePath = join(
    tmpdir(),
    `assethub-clipboard-${process.pid}-${Date.now()}.png`,
  )
  const readTempFile = async (): Promise<Blob> =>
    await readBlob(filePath, 'image/png')

  try {
    await execFileAsync('pngpaste', [filePath], {timeout: 10000})
    return await readTempFile()
  } catch (pngpasteError) {
    const quoteAppleScriptString = (value: string): string =>
      `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
    const pngClass = `${String.fromCharCode(0x00ab)}class PNGf${String.fromCharCode(0x00bb)}`
    const script = [
      `set outPath to ${quoteAppleScriptString(filePath)}`,
      `set pngData to the clipboard as ${pngClass}`,
      'set fileRef to open for access (POSIX file outPath) with write permission',
      'try',
      'set eof fileRef to 0',
      'write pngData to fileRef',
      'close access fileRef',
      'on error errMsg',
      'try',
      'close access fileRef',
      'end try',
      'error errMsg',
      'end try',
    ].join('\n')
    try {
      await execFileAsync('osascript', ['-e', script], {timeout: 10000})
      return await readTempFile()
    } catch (osascriptError) {
      const details =
        osascriptError instanceof Error
          ? osascriptError.message
          : pngpasteError instanceof Error
            ? pngpasteError.message
            : 'unknown error'
      throw new Error(
        `Could not read an image from the clipboard. Copy an image, install pngpaste, or pass bytes through --stdin/--stdin-base64/--stdin-json. Details: ${details}`,
      )
    }
  } finally {
    await unlink(filePath).catch(() => undefined)
  }
}

const uploadSourceDescriptor = async ({
  descriptor,
  client,
  mediaType,
  preferUploadId,
}: {
  descriptor: SourceDescriptor
  client: ReturnType<typeof createAssetHubClient>
  mediaType: FileMediaType
  preferUploadId?: boolean
}): Promise<Source> => {
  if (descriptor.kind === 'source') {
    return descriptor.source
  }

  const fileName =
    descriptor.kind === 'file' ? basename(descriptor.path) : descriptor.fileName
  const fileNameWithExtension = ensureFileNameExtension(
    fileName,
    mediaType,
    descriptor.contentType,
  )
  const contentType = resolveUploadContentType(
    fileNameWithExtension,
    descriptor.contentType,
  )
  const file =
    descriptor.kind === 'file'
      ? await readBlob(descriptor.path, contentType)
      : isNonspecificContentType(descriptor.blob.type) && contentType != null
        ? new Blob([descriptor.blob], {type: contentType})
        : descriptor.blob
  const upload = await client.v2.uploadFile({
    file,
    fileName: fileNameWithExtension,
    mediaType,
  })
  if (preferUploadId) {
    if (!upload.uploadId)
      throw new Error('Server did not return a durable upload ID')
    return {uploadId: upload.uploadId}
  }
  return {fileRef: upload.fileRef}
}

export const resolveSource = async ({
  flags,
  client,
  fileMediaType,
  preferUploadId,
}: {
  flags: Flags
  client: ReturnType<typeof createAssetHubClient>
  fileMediaType: FileMediaType
  preferUploadId?: boolean
}): Promise<Source | undefined> => {
  const providedCount = sourceInputCount(flags)
  if (providedCount === 0) {
    return undefined
  }
  if (providedCount > 1) {
    throw new Error(exactlyOneSourceMessage)
  }

  const sourceResourceId = getSourceResourceIdFlag(flags)
  if (sourceResourceId != null) {
    return {
      resourceId: assertFlagHasValue(
        sourceResourceId,
        '--source-id/--source-resource-id <id>',
      ),
    }
  }

  const sourceUrl = getSourceUrlFlag(flags)
  if (sourceUrl != null) {
    return {
      url: assertFlagHasValue(sourceUrl, '--source-url/--image-url <url>'),
    }
  }

  const fileRefJson = getFlag(flags, 'file-ref-json')
  if (fileRefJson != null) {
    return {
      fileRef: parseFileRef(
        assertFlagHasValue(fileRefJson, '--file-ref-json <json>'),
      ),
    }
  }

  const filePath = getFlag(flags, 'file')
  if (filePath != null) {
    return await uploadSourceDescriptor({
      descriptor: {
        kind: 'file',
        path: assertFlagHasValue(filePath, '--file <path>'),
      },
      client,
      mediaType: fileMediaType,
      preferUploadId,
    })
  }

  const dataUri = getFlag(flags, 'data-uri')
  if (dataUri != null) {
    return await uploadSourceDescriptor({
      descriptor: descriptorFromDataUri(
        assertFlagHasValue(dataUri, '--data-uri <uri>'),
        fileMediaType,
        getFlag(flags, 'file-name') ?? 'data-uri',
        '--data-uri',
      ),
      client,
      mediaType: fileMediaType,
      preferUploadId,
    })
  }

  if (getFlag(flags, 'source-json') != null) {
    const parsed = parseJsonValue(
      await readSourceJsonFlag(flags),
      '--source-json',
    )
    const descriptor = sourceDescriptorFromJson(parsed, {
      mediaType: fileMediaType,
      fallbackFileName:
        getFlag(flags, 'file-name') ??
        defaultFileNameForMediaType(fileMediaType),
    })
    if (descriptor == null) {
      throw new Error(
        '--source-json did not contain a usable source. Expected url, image_url.url, resourceId, fileRef, data URI, base64 data, or path.',
      )
    }
    return await uploadSourceDescriptor({
      descriptor,
      client,
      mediaType: fileMediaType,
      preferUploadId,
    })
  }

  if (hasFlag(flags, 'stdin-json')) {
    const parsed = parseJsonValue(await readStdin(), '--stdin-json')
    const descriptor = sourceDescriptorFromJson(parsed, {
      mediaType: fileMediaType,
      fallbackFileName:
        getFlag(flags, 'file-name') ??
        defaultFileNameForMediaType(fileMediaType),
    })
    if (descriptor == null) {
      throw new Error(
        '--stdin-json did not contain a usable source. Expected url, image_url.url, resourceId, fileRef, data URI, base64 data, or path.',
      )
    }
    return await uploadSourceDescriptor({
      descriptor,
      client,
      mediaType: fileMediaType,
      preferUploadId,
    })
  }

  if (hasFlag(flags, 'stdin-data-uri')) {
    return await uploadSourceDescriptor({
      descriptor: descriptorFromDataUri(
        await readStdin(),
        fileMediaType,
        getFlag(flags, 'file-name') ?? 'stdin-data-uri',
        '--stdin-data-uri',
      ),
      client,
      mediaType: fileMediaType,
      preferUploadId,
    })
  }

  if (hasFlag(flags, 'stdin-base64')) {
    return await uploadSourceDescriptor({
      descriptor: descriptorFromBase64({
        value: await readStdin(),
        contentType: getContentTypeFlag(flags),
        fileName:
          getFlag(flags, 'file-name') ??
          defaultFileNameForMediaType(fileMediaType),
        mediaType: fileMediaType,
        flagName: '--stdin-base64',
      }),
      client,
      mediaType: fileMediaType,
      preferUploadId,
    })
  }

  if (hasFlag(flags, 'clipboard')) {
    if (fileMediaType !== 'image') {
      throw new Error('--clipboard is only supported for image inputs.')
    }
    return await uploadSourceDescriptor({
      descriptor: {
        kind: 'blob',
        blob: await readClipboardImage(),
        fileName: ensureFileNameExtension(
          getFlag(flags, 'file-name') ?? 'clipboard.png',
          fileMediaType,
          'image/png',
        ),
        contentType: 'image/png',
      },
      client,
      mediaType: fileMediaType,
      preferUploadId,
    })
  }

  if (hasFlag(flags, 'stdin')) {
    return await uploadSourceDescriptor({
      descriptor: {
        kind: 'blob',
        blob: await readStdinBlob(getContentTypeFlag(flags)),
        fileName: ensureFileNameExtension(
          getFlag(flags, 'file-name') ??
            defaultFileNameForMediaType(fileMediaType),
          fileMediaType,
          getContentTypeFlag(flags),
        ),
        contentType: getContentTypeFlag(flags),
      },
      client,
      mediaType: fileMediaType,
      preferUploadId,
    })
  }

  return undefined
}

export const requireSource = async (options: {
  flags: Flags
  client: ReturnType<typeof createAssetHubClient>
  fileMediaType: FileMediaType
  preferUploadId?: boolean
}): Promise<Source> => {
  const source = await resolveSource(options)
  if (source == null) {
    throw new Error(missingSourceMessage)
  }
  return source
}

export const resolveProductionAnalyzeSource = async (
  ctx: CommandContext,
): Promise<ProductionAnalyzeSourceInput> => {
  const source = await recordedSource(
    ctx,
    await requireSource({
      flags: ctx.flags,
      client: ctx.client,
      fileMediaType: 'image',
      preferUploadId: true,
    }),
  )
  return productionAnalyzeSourceFromSource(source!)
}

export const productionAnalyzeSourceFromSource = (
  source: Source,
): ProductionAnalyzeSourceInput => {
  if (source.uploadId) return {uploadId: source.uploadId}
  if (source.resourceId) return {imageAssetId: source.resourceId}
  if (source.url) return {imageUrl: source.url}
  if (source.fileRef) return {imageBlobLocation: source.fileRef}
  throw new Error(missingSourceMessage)
}

export const sourceFromProductionAnalyzeSource = (
  source: Partial<ProductionAnalyzeSourceInput>,
): Source => {
  if (source.uploadId) return {uploadId: source.uploadId}
  if (source.imageAssetId != null) {
    return {resourceId: source.imageAssetId}
  }
  if (source.imageUrl != null) {
    return {url: source.imageUrl}
  }
  if (source.imageBlobLocation) return {fileRef: source.imageBlobLocation}
  throw new Error(missingSourceMessage)
}

export const recordedSource = async (
  ctx: CommandContext,
  source?: Source,
): Promise<Source | undefined> => {
  if (!source) return undefined
  if (source.url) {
    const imported = await ctx.client.v2.importFile({
      url: source.url,
      mediaType: 'image',
    })
    if (!imported.uploadId)
      throw new Error('Server did not return a durable upload ID')
    return {uploadId: imported.uploadId}
  }
  if (source.fileRef)
    throw new Error(
      'Canvas history requires --file, --source-id, --source-url or an uploadId; raw fileRef is unsupported',
    )
  return source
}

export const graphSourceInput = async (
  ctx: CommandContext,
  canvasId: number,
): Promise<
  | {source: Source; graphSource: NonNullable<ExecutionContext['graphSource']>}
  | undefined
> => {
  const fromNode = getFlag(ctx.flags, 'from-node')
  if (!fromNode) {
    if (getFlag(ctx.flags, 'graph-revision'))
      throw new Error('--graph-revision requires --from-node')
    return undefined
  }
  if (sourceInputCount(ctx.flags) || getFlag(ctx.flags, 'input-json'))
    throw new Error(
      '--from-node cannot be combined with another source or --input-json',
    )
  const separator = fromNode.indexOf('/')
  if (separator < 1) throw new Error('--from-node must be <graphId>/<nodeId>')
  const graphId = fromNode.slice(0, separator),
    nodeId = fromNode.slice(separator + 1)
  const revision = requireFlag(ctx.flags, 'graph-revision')
  const graph = await ctx.client.v2.getCanvasGraph(canvasId)
  if (graph.graphId !== graphId || graph.revision !== revision)
    throw new Error(
      'Graph revision changed or belongs to another canvas; read graph show again',
    )
  const node = graph.nodes.find(item => item.id === nodeId)
  const assetId = node?.metadata.assetId
  if (typeof assetId !== 'string')
    throw new Error('Graph node has no source asset in this graph projection')
  return {
    source: {resourceId: assetId},
    graphSource: {graphId, nodeId, revision},
  }
}
