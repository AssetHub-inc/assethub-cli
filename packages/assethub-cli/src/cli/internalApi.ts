import {
  AssetHubApiError,
  type ApiErrorPayload,
  type ApiSuccess,
} from '@assethub/api-client'

import {print} from './args.js'
import type {CommandContext} from './types.js'

/**
 * Every status this module treats as an input, auth, or capability problem
 * rather than a platform fault — see the "Exit codes" section of the brief.
 * A status outside this set (5xx, network) is left to propagate to the
 * top-level catch, which is the existing exit(1) path every other command
 * already uses for an infrastructure failure.
 */
export const CALLER_ERROR_STATUSES = new Set([400, 401, 403, 404, 409, 410, 422])

/**
 * Why 404 and 403 are not told apart here, and must not be.
 *
 * A canvas belonging to another organization answers 404, not 403 — the same
 * answer a canvas that does not exist gets, and the same choice `/memory/start`
 * makes. Canvas ids are sequential enough that a distinguishable 403 would let
 * a caller walk the id space and learn which ones exist, so the server refuses
 * to be that oracle.
 *
 * The CLI's job is to not undo that. Both statuses land in the set above, both
 * print the server's own message, and both exit 2. Do not add a branch that
 * words them differently, and do not "improve" the message by asserting the
 * canvas is missing — from here the two cases are genuinely indistinguishable,
 * which is the point.
 */
export const internalV2Request = async <T>(
  ctx: Pick<CommandContext, 'auth'>,
  method: 'GET' | 'POST',
  path: string,
  /** Sent as JSON; bytes are sent as they are. */
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> => {
  const baseUrl = ctx.auth.baseUrl.replace(/\/+$/, '')
  const response = await fetch(`${baseUrl}/api/v2${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${ctx.auth.apiKey}`,
      ...(ctx.auth.workspaceId
        ? {'X-AssetHub-Workspace': ctx.auth.workspaceId}
        : {}),
      'Content-Type':
        body instanceof Uint8Array
          ? 'application/octet-stream'
          : 'application/json',
    },
    body:
      body instanceof Uint8Array
        ? (body as Uint8Array<ArrayBuffer>)
        : body === undefined
          ? undefined
          : JSON.stringify(body),
    signal,
  })
  const payload = (await response.json().catch(() => ({}))) as
    | ApiSuccess<T>
    | ApiErrorPayload
  if (!response.ok || payload.success !== true) {
    const errorPayload = payload as ApiErrorPayload
    throw new AssetHubApiError({
      status: response.status,
      code: errorPayload.error?.code ?? 'UNKNOWN_ERROR',
      message:
        errorPayload.error?.message ??
        `AssetHub API request failed with status ${response.status}`,
      payload,
      requestId: errorPayload.error?.requestId,
    })
  }
  return (payload as ApiSuccess<T>).data
}

/**
 * Runs one internal-API command with the same caller-error boundary
 * `commandMemory` uses: a 4xx in `CALLER_ERROR_STATUSES` prints the server's
 * own error and exits 2 (the 404 a non-internal key gets included — see the
 * note above `internalV2Request` on why it is not reworded); anything else
 * propagates to the top-level catch.
 */
export const runInternalCommand = async (
  operation: () => Promise<void>,
): Promise<void> => {
  try {
    await operation()
  } catch (error) {
    if (
      error instanceof AssetHubApiError &&
      CALLER_ERROR_STATUSES.has(error.status)
    ) {
      print({
        error: {code: error.code, message: error.message, status: error.status},
      })
      process.exitCode = 2
      return
    }
    throw error
  }
}
