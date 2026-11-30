import type {BlobLocation, FileMediaType} from '@assethub/api-client'
import {readFile} from 'node:fs/promises'
import {extname} from 'node:path'
import {isRecord} from './args.js'

export const isBlobLocation = (value: unknown): value is BlobLocation => {
  if (!isRecord(value) || typeof value.type !== 'string') {
    return false
  }
  if (
    value.type === 'supabase' &&
    typeof value.bucket === 'string' &&
    typeof value.path === 'string'
  ) {
    return true
  }
  if (value.type === 'signedSupabase' && typeof value.signedUrl === 'string') {
    return true
  }
  if (value.type === 'asset' && typeof value.assetId === 'string') {
    return true
  }
  return false
}

export const parseFileRef = (value: string): BlobLocation => {
  const parsed = JSON.parse(value) as unknown
  if (!isBlobLocation(parsed)) {
    throw new Error('--file-ref-json must be a BlobLocation JSON object')
  }
  return parsed
}

const blobFromBuffer = (buffer: Buffer, type?: string): Blob => {
  const arrayBuffer = buffer.buffer.slice(
    buffer.byteOffset,
    buffer.byteOffset + buffer.byteLength,
  ) as ArrayBuffer
  return new Blob([arrayBuffer], type == null ? undefined : {type})
}

export const readBlob = async (filePath: string, type?: string): Promise<Blob> =>
  blobFromBuffer(await readFile(filePath), type)

export const blobFromDataUri = (
  value: string,
  flagName = '--data-uri',
): {blob: Blob; contentType?: string} => {
  const trimmed = value.trim()
  const match = trimmed.match(/^data:([^;,]+)?(;base64)?,(.*)$/s)
  if (match == null) {
    throw new Error(`${flagName} must be a valid data URI.`)
  }

  const contentType = match[1] === '' ? undefined : match[1]
  const isBase64 = match[2] != null
  const payload = (match[3] ?? '').replace(/\s+/g, '')
  const buffer = isBase64
    ? Buffer.from(payload, 'base64')
    : Buffer.from(decodeURIComponent(payload), 'utf8')
  return {
    blob: blobFromBuffer(buffer, contentType),
    contentType,
  }
}

export const blobFromBase64 = (
  value: string,
  contentType: string | undefined,
  flagName: string,
): {blob: Blob; contentType?: string} => {
  const trimmed = value.trim()
  if (trimmed.startsWith('data:')) {
    return blobFromDataUri(trimmed, flagName)
  }
  const normalized = trimmed
    .replace(/\s+/g, '')
    .replace(/-/g, '+')
    .replace(/_/g, '/')
  if (normalized === '') {
    throw new Error(`${flagName} input is empty.`)
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(normalized)) {
    throw new Error(`${flagName} must contain base64 data or a data URI.`)
  }
  const buffer = Buffer.from(normalized, 'base64')
  if (buffer.byteLength === 0) {
    throw new Error(`${flagName} did not decode to any bytes.`)
  }
  return {
    blob: blobFromBuffer(buffer, contentType),
    contentType,
  }
}

const extensionFromMimeType = (
  mimeType: string | undefined,
  mediaType: FileMediaType,
): string => {
  if (mimeType === 'image/png') return 'png'
  if (mimeType === 'image/jpeg') return 'jpg'
  if (mimeType === 'image/webp') return 'webp'
  if (mimeType === 'image/gif') return 'gif'
  if (mimeType === 'model/gltf-binary') return 'glb'
  if (mimeType === 'model/gltf+json') return 'gltf'
  return mediaType === 'image' ? 'png' : 'glb'
}

const contentTypeFromExtension = (extension: string): string | undefined => {
  switch (extension.toLowerCase()) {
    case 'png':
      return 'image/png'
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg'
    case 'webp':
      return 'image/webp'
    case 'gif':
      return 'image/gif'
    case 'bmp':
      return 'image/bmp'
    case 'tif':
    case 'tiff':
      return 'image/tiff'
    case 'glb':
      return 'model/gltf-binary'
    case 'gltf':
      return 'model/gltf+json'
    case 'obj':
      return 'model/obj'
    case 'fbx':
      return 'application/fbx'
    case 'stl':
      return 'model/stl'
    case 'ply':
      return 'text/plain'
    case 'usdz':
      return 'model/vnd.usdz+zip'
    case 'usd':
    case 'usdc':
      return 'model/vnd.usd'
    default:
      return undefined
  }
}

export const isNonspecificContentType = (contentType: string | undefined): boolean => {
  const clean = contentType?.split(';')[0]?.trim().toLowerCase() ?? ''
  return (
    clean === '' ||
    clean === 'application/octet-stream' ||
    clean === 'binary/octet-stream'
  )
}

const inferContentTypeFromFileName = (fileName: string): string | undefined => {
  const extension = extname(fileName).replace(/^\./, '')
  if (extension === '') return undefined
  return contentTypeFromExtension(extension)
}

export const resolveUploadContentType = (
  fileName: string,
  explicitContentType?: string,
): string | undefined => {
  if (!isNonspecificContentType(explicitContentType)) {
    return explicitContentType
  }
  return inferContentTypeFromFileName(fileName)
}

export const ensureFileNameExtension = (
  fileName: string,
  mediaType: FileMediaType,
  mimeType?: string,
): string => {
  if (extname(fileName) !== '') {
    return fileName
  }
  return `${fileName}.${extensionFromMimeType(mimeType, mediaType)}`
}
