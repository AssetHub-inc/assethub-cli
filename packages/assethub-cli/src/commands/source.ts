import {parseMediaType, print, requireFlag} from '../cli/args.js'
import {resolveSource} from '../cli/source.js'
import {missingSourceMessage} from '../cli/sourceJson.js'
import type {CommandContext} from '../cli/types.js'

export const commandSource = async (
  subcommand: string | undefined,
  ctx: CommandContext,
): Promise<void> => {
  if (subcommand !== 'create') {
    throw new Error('Unknown source command. Use "source create".')
  }

  const mediaType = parseMediaType(requireFlag(ctx.flags, 'media-type'))
  const source = await resolveSource({
    flags: ctx.flags,
    client: ctx.client,
    fileMediaType: mediaType,
    preferUploadId: true,
  })

  if (!source) throw new Error(missingSourceMessage)
  if (source.uploadId != null) {
    print({source, uploadId: source.uploadId, mediaType})
    return
  }
  if (source.url != null) {
    print({source, url: source.url, mediaType})
    return
  }

  if (source.resourceId != null) {
    print({source, resourceId: source.resourceId, mediaType})
    return
  }

  print({source, fileRef: source.fileRef, mediaType})
}
