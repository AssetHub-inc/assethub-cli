import {mkdir, writeFile} from 'node:fs/promises'
import {basename, extname, join} from 'node:path'
import {getFlag, hasFlag} from './args.js'
import type {DownloadManifestEntry, Flags} from './types.js'

const redactUrl = (value: string): string => {
  try {
    const url = new URL(value)
    url.search = ''
    url.hash = ''
    return url.toString()
  } catch {
    return value
  }
}

const collectHttpUrls = (
  value: unknown,
  urls = new Set<string>(),
): Set<string> => {
  if (typeof value === 'string') {
    try {
      const url = new URL(value)
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        urls.add(value)
      }
    } catch {
      // Ignore non-URL strings.
    }
    return urls
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      collectHttpUrls(item, urls)
    }
    return urls
  }

  if (value != null && typeof value === 'object') {
    for (const item of Object.values(value)) {
      collectHttpUrls(item, urls)
    }
  }
  return urls
}

const extensionFromContentType = (contentType: string | null): string => {
  if (contentType == null) {
    return ''
  }
  const clean = contentType.split(';')[0]?.trim().toLowerCase()
  switch (clean) {
    case 'image/png':
      return '.png'
    case 'image/jpeg':
      return '.jpg'
    case 'image/webp':
      return '.webp'
    case 'image/gif':
      return '.gif'
    case 'model/gltf-binary':
      return '.glb'
    case 'model/gltf+json':
      return '.gltf'
    case 'application/octet-stream':
    default:
      return ''
  }
}

const safeDownloadFileName = (
  value: string,
  index: number,
  contentType: string | null,
): string => {
  let name = `asset-${index + 1}`
  try {
    const url = new URL(value)
    const fromPath = basename(url.pathname)
    if (fromPath !== '' && fromPath !== '/' && fromPath !== '.') {
      name = fromPath
    }
  } catch {
    // Keep fallback name.
  }

  name = name.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^_+/, '')
  if (name === '' || name === '.' || name === '..') {
    name = `asset-${index + 1}`
  }
  if (extname(name) === '') {
    name = `${name}${extensionFromContentType(contentType)}`
  }
  return `${String(index + 1).padStart(3, '0')}-${name}`
}

export const maybeDownloadUrls = async (
  flags: Flags,
  value: unknown,
): Promise<{outDir: string; files: DownloadManifestEntry[]} | undefined> => {
  if (!hasFlag(flags, 'download')) {
    return undefined
  }

  const outDir = getFlag(flags, 'out-dir') ?? getFlag(flags, 'out')
  if (outDir == null || outDir === 'true') {
    throw new Error(
      'Missing download output directory. Pass --out-dir <dir> or --out <dir>.',
    )
  }
  await mkdir(outDir, {recursive: true})

  const urls = [...collectHttpUrls(value)]
  const files: DownloadManifestEntry[] = []
  for (const [index, url] of urls.entries()) {
    const response = await fetch(url)
    if (!response.ok) {
      throw new Error(
        `Download failed: ${redactUrl(url)} returned HTTP ${response.status}`,
      )
    }
    const contentType = response.headers.get('content-type')
    const bytes = new Uint8Array(await response.arrayBuffer())
    const fileName = safeDownloadFileName(url, index, contentType)
    const filePath = join(outDir, fileName)
    await writeFile(filePath, bytes)
    files.push({
      url: redactUrl(url),
      path: filePath,
      contentType,
      bytes: bytes.byteLength,
    })
  }

  const manifest = {generatedAt: new Date().toISOString(), files}
  await writeFile(
    join(outDir, 'manifest.json'),
    `${JSON.stringify(manifest, null, 2)}\n`,
  )
  return {outDir, files}
}

export const withOptionalDownloads = async (
  flags: Flags,
  value: Record<string, unknown>,
): Promise<Record<string, unknown>> => {
  const downloads = await maybeDownloadUrls(flags, value)
  return downloads == null ? value : {...value, downloads}
}
