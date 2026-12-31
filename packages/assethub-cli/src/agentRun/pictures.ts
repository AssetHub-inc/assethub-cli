import {readFile, stat} from 'node:fs/promises'

import {MODEL_BYTES, PICTURE_BYTES} from './types.js'

/** By the bytes, never by the file name. */
export const pictureExtension = (bytes: Buffer): string | null => {
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'png'
  if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff') return 'jpg'
  if (bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp'
  return null
}

export const readPicture = async (path: string, given: string): Promise<Buffer> => {
  if ((await stat(path)).size > PICTURE_BYTES)
    throw new Error(`${given} is over 4 MB. Save a smaller copy, for example as JPEG`)
  const bytes = await readFile(path)
  if (!pictureExtension(bytes)) throw new Error(`${given} is not a PNG, JPEG or WebP picture`)
  return bytes
}

// The web viewer has no decoder for these.
const UNREADABLE = ['KHR_draco_mesh_compression', 'EXT_meshopt_compression', 'KHR_meshopt_compression', 'KHR_texture_basisu']
const requiredExtensions = (bytes: Buffer): string[] | null => {
  if (bytes.length < 20 || bytes.toString('latin1', 16, 20) !== 'JSON') return null
  try {
    const json = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12))) as {extensionsRequired?: unknown}
    return Array.isArray(json.extensionsRequired) ? json.extensionsRequired.map(String) : []
  } catch {
    return null
  }
}

/** A binary glTF 2 file that is exactly as long as it says. */
export const readModel = async (path: string, given: string): Promise<Buffer> => {
  if ((await stat(path)).size > MODEL_BYTES)
    throw new Error(`${given} is over 12 MB. Export a smaller GLB (fewer triangles or smaller textures)`)
  const bytes = await readFile(path)
  if (
    bytes.length < 12 ||
    bytes.toString('latin1', 0, 4) !== 'glTF' ||
    bytes.readUInt32LE(4) !== 2 ||
    bytes.readUInt32LE(8) !== bytes.length
  )
    throw new Error(`${given} is not a GLB (binary glTF 2) file`)
  const required = requiredExtensions(bytes)
  if (!required) throw new Error(`${given} is not a GLB (binary glTF 2) file`)
  const unreadable = required.filter(name => UNREADABLE.includes(name))
  if (unreadable.length)
    throw new Error(`${given} needs ${unreadable.join(', ')}, which the web cannot open. Export the GLB without compression`)
  return bytes
}
