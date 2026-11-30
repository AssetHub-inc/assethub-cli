import type {FileMediaType, Source} from '@assethub/api-client'
import {readFile} from 'node:fs/promises'
import {
  getFlag,
  getSourceResourceIdFlag,
  getSourceUrlFlag,
  hasFlag,
  isRecord,
  readStdin,
} from './args.js'
import {
  blobFromBase64,
  blobFromDataUri,
  ensureFileNameExtension,
  isBlobLocation,
} from './blob.js'
import type {Flags, SourceDescriptor} from './types.js'

export const missingSourceMessage =
  'Missing source. Pass --file, --source-url, --source-resource-id, --source-id, --file-ref-json, --stdin, --stdin-base64, --stdin-data-uri, --stdin-json, --source-json, --data-uri, or --clipboard.'

export const exactlyOneSourceMessage =
  'Pass exactly one source input: --file, --source-url/--image-url, --source-id/--source-resource-id, --file-ref-json, --stdin, --stdin-base64, --stdin-data-uri, --stdin-json, --source-json, --data-uri, or --clipboard.'

/**
 * Parses one `--part` value for `composer run`/`composer refine` into a
 * composer part. Plain `<mesh-asset-id>` composes without a part-reference
 * image (Composer V6 then requires it via `--input-json` or falls back to
 * the mesh's own thumbnail, if enabled). `<mesh-asset-id>:<part-image-asset-id>`
 * attaches the image the part's mesh was generated from, matching what the
 * canvas node graph supplies automatically for UI-driven runs.
 */
export const sourceInputCount = (flags: Flags): number =>
  [
    getSourceResourceIdFlag(flags) != null,
    getSourceUrlFlag(flags) != null,
    getFlag(flags, 'file-ref-json') != null,
    getFlag(flags, 'file') != null,
    getFlag(flags, 'data-uri') != null,
    hasFlag(flags, 'stdin'),
    hasFlag(flags, 'stdin-base64'),
    hasFlag(flags, 'stdin-data-uri'),
    hasFlag(flags, 'stdin-json'),
    getFlag(flags, 'source-json') != null,
    hasFlag(flags, 'clipboard'),
  ].filter(Boolean).length

const sourceFromString = (value: string): Source | undefined => {
  const trimmed = value.trim()
  if (trimmed === '' || trimmed.startsWith('data:')) {
    return undefined
  }
  try {
    const url = new URL(trimmed)
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      return {url: trimmed}
    }
  } catch {
    // Ignore non-URL strings.
  }
  return undefined
}

const getFirstString = (
  record: Record<string, unknown>,
  keys: readonly string[],
): string | undefined => {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'string' && value.trim() !== '') {
      return value
    }
  }
  return undefined
}

const stringFromJsonImageUrl = (value: unknown): string | undefined => {
  if (typeof value === 'string' && value.trim() !== '') {
    return value
  }
  if (isRecord(value)) {
    return getFirstString(value, ['url'])
  }
  return undefined
}

export const descriptorFromDataUri = (
  value: string,
  mediaType: FileMediaType,
  fileName: string,
  flagName: string,
): SourceDescriptor => {
  const {blob, contentType} = blobFromDataUri(value, flagName)
  return {
    kind: 'blob',
    blob,
    fileName: ensureFileNameExtension(fileName, mediaType, contentType),
    contentType,
  }
}

export const descriptorFromBase64 = ({
  value,
  contentType,
  fileName,
  mediaType,
  flagName,
}: {
  value: string
  contentType?: string
  fileName: string
  mediaType: FileMediaType
  flagName: string
}): SourceDescriptor => {
  const decoded = blobFromBase64(value, contentType, flagName)
  return {
    kind: 'blob',
    blob: decoded.blob,
    fileName: ensureFileNameExtension(fileName, mediaType, decoded.contentType),
    contentType: decoded.contentType,
  }
}

export const sourceDescriptorFromJson = (
  value: unknown,
  options: {
    mediaType: FileMediaType
    fallbackFileName: string
  },
): SourceDescriptor | undefined => {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed === '') {
      return undefined
    }
    if (trimmed.startsWith('data:')) {
      return descriptorFromDataUri(
        trimmed,
        options.mediaType,
        options.fallbackFileName,
        '--source-json',
      )
    }
    const source = sourceFromString(trimmed)
    return source == null ? undefined : {kind: 'source', source}
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      const found = sourceDescriptorFromJson(item, options)
      if (found != null) {
        return found
      }
    }
    return undefined
  }

  if (!isRecord(value)) {
    return undefined
  }

  const nestedSource = value.source
  if (nestedSource != null) {
    const found = sourceDescriptorFromJson(nestedSource, options)
    if (found != null) {
      return found
    }
  }

  const imageUrl = stringFromJsonImageUrl(value.image_url ?? value.imageUrl)
  if (imageUrl != null) {
    if (imageUrl.trim().startsWith('data:')) {
      return descriptorFromDataUri(
        imageUrl,
        options.mediaType,
        options.fallbackFileName,
        '--source-json',
      )
    }
    return {kind: 'source', source: {url: imageUrl}}
  }

  const resourceId = getFirstString(value, [
    'resourceId',
    'resource_id',
    'sourceResourceId',
    'source_resource_id',
    'sourceId',
    'source_id',
    'imageAssetId',
    'image_asset_id',
    'assetId',
    'asset_id',
  ])
  if (resourceId != null) {
    return {kind: 'source', source: {resourceId}}
  }

  const uploadId = getFirstString(value, ['uploadId', 'upload_id'])
  if (uploadId != null) return {kind: 'source', source: {uploadId}}

  const fileRefValue =
    value.fileRef ??
    value.file_ref ??
    value.imageBlobLocation ??
    value.image_blob_location ??
    value.blobLocation ??
    value.blob_location
  if (isBlobLocation(fileRefValue)) {
    return {kind: 'source', source: {fileRef: fileRefValue}}
  }

  const dataUri = getFirstString(value, ['dataUri', 'data_uri'])
  if (dataUri != null) {
    return descriptorFromDataUri(
      dataUri,
      options.mediaType,
      getFirstString(value, ['fileName', 'file_name', 'name']) ??
        options.fallbackFileName,
      '--source-json',
    )
  }

  const contentType = getFirstString(value, [
    'contentType',
    'content_type',
    'mimeType',
    'mime_type',
    'media_type',
  ])
  const base64Value = getFirstString(value, ['base64', 'data', 'content'])
  if (base64Value != null && (value.type === 'base64' || contentType != null)) {
    return descriptorFromBase64({
      value: base64Value,
      contentType,
      fileName:
        getFirstString(value, ['fileName', 'file_name', 'name']) ??
        options.fallbackFileName,
      mediaType: options.mediaType,
      flagName: '--source-json',
    })
  }

  const url = getFirstString(value, [
    'sourceUrl',
    'source_url',
    'url',
    'publicUrl',
    'public_url',
  ])
  if (url != null) {
    const source = sourceFromString(url)
    if (source != null) {
      return {kind: 'source', source}
    }
  }

  const path = getFirstString(value, ['path', 'file', 'filePath', 'file_path'])
  if (path != null) {
    return {kind: 'file', path}
  }

  const preferredKeys = [
    'input',
    'image',
    'asset',
    'file',
    'message',
    'messages',
    'content',
    'attachments',
  ]
  for (const key of preferredKeys) {
    const found = sourceDescriptorFromJson(value[key], options)
    if (found != null) {
      return found
    }
  }

  for (const entry of Object.values(value)) {
    const found = sourceDescriptorFromJson(entry, options)
    if (found != null) {
      return found
    }
  }
  return undefined
}

export const readSourceJsonFlag = async (flags: Flags): Promise<string> => {
  const value = getFlag(flags, 'source-json')
  if (value == null || value === 'true' || value.trim() === '') {
    throw new Error(
      'Missing required flag value: --source-json <json|@file|@->',
    )
  }
  if (value === '@-' || value === '-') {
    return await readStdin()
  }
  if (value.startsWith('@')) {
    return await readFile(value.slice(1), 'utf8')
  }
  return value
}
