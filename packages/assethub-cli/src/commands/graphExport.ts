import {downloadCanvasGraphZip} from '../canvasGraphDownload.js'
import {join, resolve} from 'node:path'
import {stderr} from 'node:process'
import {
  getFlag,
  hasFlag,
  parsePositiveIntegerFlag,
  print,
  requireFlag,
} from '../cli/args.js'
import {internalV2Request} from '../cli/internalApi.js'
import type {CommandContext} from '../cli/types.js'

/** Mirrors `MAX_EXPORTS_PER_CALL` on the server: a longer POST is a 400, so
 *  `export-canvas` chunks instead of letting the API refuse the batch. */
const CANVAS_EXPORT_CHUNK_SIZE = 50

/** An export is a Trigger task that reads a room, builds a graph and zips its
 *  blobs — minutes, not seconds — so poll slower than the memory family. */
const CANVAS_EXPORT_POLL_INTERVAL_MS = 5000

/** Default `--timeout` for `export-canvas --wait`, in seconds. A 50-canvas
 *  batch of large rooms can take a while; twice the memory default. */
const CANVAS_EXPORT_DEFAULT_TIMEOUT_SECONDS = 1800

/** Per-file download deadline. The signal covers the WHOLE body, and a
 *  canvas zip carries up to 400 MiB of blobs — the `canvas download` deadline
 *  (120 s) would need >3 MB/s to finish one, so give a file the same budget
 *  as the batch. */
const CANVAS_EXPORT_DOWNLOAD_TIMEOUT_MS = 1_800_000

export type CanvasExportStatus = 'queued' | 'running' | 'ready' | 'failed'

type CanvasExportQueuedJob = {
  jobId: string
  projectId: number
  graphId: string
}

type CanvasExportJobsResponse = {jobs: CanvasExportQueuedJob[]}

type CanvasExportJobResponse = {
  jobId: string
  projectId: number | null
  graphId: string | null
  status: CanvasExportStatus
  rev: number | null
  sizeBytes: number | null
  blobCount: number | null
  error: string | null
  createdAt: string
  completedAt: string | null
  download: {url: string; fileName: string; expiresAt: string} | null
}

const CANVAS_EXPORT_TERMINAL_STATUSES: ReadonlySet<CanvasExportStatus> =
  new Set(['ready', 'failed'])

/** Global `setTimeout` rather than `timers/promises`' `delay`, so a test's
 *  fake clock can drive the poll loop instead of waiting the real interval. */
const sleep = (ms: number): Promise<void> =>
  new Promise(resolvePromise => setTimeout(resolvePromise, ms))

/** What `export-canvas` prints for a job: the status row WITHOUT the signed
 *  archive URL. The zip is already on disk (or recorded under `failed`), and a
 *  signed link in stdout is a credential in a log — same rule as
 *  `canvas download`, which never writes signed URLs into its bundle. */
const printableExportJob = (
  job: CanvasExportJobResponse | CanvasExportQueuedJob,
): Record<string, unknown> => {
  if (!('download' in job) || job.download == null) return job
  const {url: _url, ...download} = job.download
  return {...job, download}
}

/** `--canvas 1,2,3` → `[1, 2, 3]`: positive integers, deduplicated, in order. */
const parseCanvasIdList = (raw: string): number[] => {
  const ids = raw
    .split(',')
    .map(part => part.trim())
    .filter(part => part.length > 0)
    .map(part => {
      const id = Number(part)
      if (!Number.isInteger(id) || id <= 0)
        throw new Error(`--canvas ids must be positive integers, got "${part}"`)
      return id
    })
  const unique = [...new Set(ids)]
  if (unique.length === 0)
    throw new Error('--canvas needs at least one canvas id')
  return unique
}

const chunk = <T>(items: T[], size: number): T[][] => {
  const chunks: T[][] = []
  for (let index = 0; index < items.length; index += size)
    chunks.push(items.slice(index, index + size))
  return chunks
}

/**
 * `assethub graph export-canvas --org <orgId> --canvas <id>[,<id>...]`.
 *
 * Without `--wait` it prints the queued jobs. With it, it polls every job to
 * a terminal status, downloads each ready zip to `<out-dir>/<projectId>-rev<rev>.zip`
 * and exits 1 if any job failed or any download failed, 3 on the deadline
 * (with the partial job list printed), 0 otherwise.
 */
export const runExportCanvas = async (ctx: CommandContext): Promise<void> => {
  const orgId = requireFlag(ctx.flags, 'org')
  const canvasIds = parseCanvasIdList(requireFlag(ctx.flags, 'canvas'))

  const jobs: CanvasExportQueuedJob[] = []
  for (const ids of chunk(canvasIds, CANVAS_EXPORT_CHUNK_SIZE)) {
    const created = await internalV2Request<CanvasExportJobsResponse>(
      ctx,
      'POST',
      '/artifact-graph/canvas-exports',
      {orgId, projectIds: ids},
    )
    jobs.push(...created.jobs)
  }
  // The API silently drops an id that is not a workflow canvas owned by
  // `--org` (missing, foreign, wrong type). For a research batch that is an
  // incomplete export, not a success: name the ids and exit 1.
  const queuedIds = new Set(jobs.map(job => job.projectId))
  const omitted = canvasIds.filter(id => !queuedIds.has(id))
  if (omitted.length > 0) process.exitCode = 1

  if (!hasFlag(ctx.flags, 'wait')) {
    print({jobs, omitted})
    return
  }

  const deadline =
    Date.now() +
    parsePositiveIntegerFlag(
      ctx.flags,
      'timeout',
      CANVAS_EXPORT_DEFAULT_TIMEOUT_SECONDS,
    ) *
      1000
  const statuses = new Map<string, CanvasExportJobResponse>()
  const pending = () =>
    jobs.filter(job => {
      const status = statuses.get(job.jobId)?.status
      return status == null || !CANVAS_EXPORT_TERMINAL_STATUSES.has(status)
    })

  let remaining = pending()
  while (remaining.length > 0) {
    for (const job of remaining) {
      statuses.set(
        job.jobId,
        await internalV2Request<CanvasExportJobResponse>(
          ctx,
          'GET',
          `/artifact-graph/canvas-exports/${job.jobId}`,
        ),
      )
    }
    remaining = pending()
    if (remaining.length === 0) break
    if (Date.now() >= deadline) {
      print({
        jobs: jobs.map(job =>
          printableExportJob(statuses.get(job.jobId) ?? job),
        ),
        omitted,
        timedOut: true,
      })
      process.exitCode = 3
      return
    }
    stderr.write(
      `[poll] ${remaining.length}/${jobs.length} canvas exports still running\n`,
    )
    await sleep(CANVAS_EXPORT_POLL_INTERVAL_MS)
  }

  const outDir = resolve(getFlag(ctx.flags, 'out-dir') ?? '.')
  const downloaded: {
    jobId: string
    projectId: number | null
    rev: number | null
    path: string
    bytes: number
    sha256: string
  }[] = []
  const failed: {jobId: string; projectId: number | null; error: string}[] = []
  const finalJobs = jobs.map(job => statuses.get(job.jobId) ?? job)

  for (const job of finalJobs) {
    if (!('status' in job) || job.status !== 'ready') continue
    const fileName = `${job.projectId ?? job.jobId}-rev${job.rev ?? 0}.zip`
    try {
      // The poll stops re-reading a job once it is `ready`, so its signed URL
      // dates from that moment; by the time a long batch reaches this file
      // (every zip is downloaded after the LAST job settles) the hour may be
      // over. Re-read the row for a URL signed now.
      const fresh = await internalV2Request<CanvasExportJobResponse>(
        ctx,
        'GET',
        `/artifact-graph/canvas-exports/${job.jobId}`,
      )
      if (fresh.download == null)
        throw new Error('No download URL is available')
      const file = await downloadCanvasGraphZip({
        url: fresh.download.url,
        destinationPath: join(outDir, fileName),
        timeoutMs: CANVAS_EXPORT_DOWNLOAD_TIMEOUT_MS,
      })
      downloaded.push({
        jobId: job.jobId,
        projectId: job.projectId,
        rev: job.rev,
        ...file,
      })
    } catch (error) {
      failed.push({
        jobId: job.jobId,
        projectId: job.projectId,
        error: error instanceof Error ? error.message : 'File download failed',
      })
    }
  }

  print({jobs: finalJobs.map(printableExportJob), omitted, downloaded, failed})
  const anyJobFailed = finalJobs.some(
    job => 'status' in job && job.status === 'failed',
  )
  if (anyJobFailed || failed.length > 0 || omitted.length > 0)
    process.exitCode = 1
}
