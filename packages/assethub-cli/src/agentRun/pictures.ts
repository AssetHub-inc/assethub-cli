import {readFile, stat} from 'node:fs/promises'

import {PICTURE_BYTES} from './types.js'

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
