import {loadKeyIntoLaunchd} from '../appEnv.js'
import {runProcess} from '../setupCommand.js'
import {basename} from 'node:path'
import {stderr} from 'node:process'
import {parseMediaType, print, requireFlag, requirePositional} from '../cli/args.js'
import {resolveAuth} from '../cli/auth.js'
import {readBlob} from '../cli/blob.js'
import type {CommandContext, Flags} from '../cli/types.js'

// `env load` is what the macOS login agent installed by `setup` runs: it copies
// the saved key into launchd's user environment so Claude and Codex, started
// from the Dock, can expand ${ASSETHUB_API_KEY} in their MCP config.
export const commandEnv = async (
  subcommand: string | undefined,
  flags: Flags,
): Promise<void> => {
  if (subcommand !== 'load')
    throw new Error('Unknown env command. Use "env load".')
  if (process.platform !== 'darwin')
    throw new Error('env load is only needed on macOS.')
  const auth = await resolveAuth(flags)
  const loaded = await loadKeyIntoLaunchd(auth.apiKey, runProcess)
  if (!loaded.ok) throw new Error(loaded.detail)
  stderr.write(`ASSETHUB_API_KEY loaded for apps (profile ${auth.profile}).\n`)
}

export const commandFiles = async (
  subcommand: string | undefined,
  positionals: string[],
  ctx: CommandContext,
): Promise<void> => {
  const mediaType = parseMediaType(requireFlag(ctx.flags, 'media-type'))

  if (subcommand === 'import') {
    const url = requirePositional(positionals, 2, 'url')
    print(await ctx.client.v2.importFile({url, mediaType}))
    return
  }

  if (subcommand === 'upload') {
    const filePath = requirePositional(positionals, 2, 'file')
    print(
      await ctx.client.v2.uploadFile({
        file: await readBlob(filePath),
        fileName: basename(filePath),
        mediaType,
      }),
    )
    return
  }

  throw new Error(
    'Unknown files command. Use "files import" or "files upload".',
  )
}
