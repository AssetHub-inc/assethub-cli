// `agent evaluate --check <dir>`: what the look evaluation read and found.
import {readFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'

type Picture = {sha256: string; type: 'image/png' | 'image/jpeg' | 'image/webp'; name: string; size: number}
type Json = Record<string, any>

const json = async (path: string): Promise<any> => {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw new Error(`Could not read ${path}`)
  }
}
const box = (region: unknown) =>
  Array.isArray(region) && region.length === 4
    ? {x: region[0], y: region[1], width: region[2], height: region[3]}
    : ((region as Json | null | undefined) ?? null)

const measure = (value: Json, limit: number | null) => ({
  value: value.value ?? null,
  limit,
  unit: String(value.unit ?? ''),
  score: value.value ?? null,
  ok: limit === null || value.value === null ? null : value.value <= limit,
  label: String(value.what ?? '').slice(0, 1000),
  ruleId: value.rule ?? null,
  region: box(value.region),
})

const LIMITS = {methods: 16, findings: 64, places: 12, measures: 160, text: 1000}
// The server's limit for what one round read.
const CHECK_BYTES = 256 * 1024

/** The details, or nothing when the server would refuse their size. */
export function checkToSend<T>(check: T, warn: (text: string) => void): T | undefined {
  if (Buffer.byteLength(JSON.stringify(check)) <= CHECK_BYTES) return check
  warn('What was read is over 256 KB. The verdicts are sent without the details.')
  return undefined
}

/** Lower is better for every measure of the evaluation skill. */
export async function readCheckFolder(
  dir: string,
  upload: (path: string) => Promise<Picture>,
  warn: (text: string) => void = () => {},
) {
  const required = async (name: string) => {
    const found = await json(join(dir, name))
    if (found === undefined) throw new Error(`${name} is missing in ${dir}. Is this an evaluation folder?`)
    return found
  }
  // Nothing is left out without saying so.
  const cut = (value: unknown, what: string) => {
    const full = String(value ?? '')
    if (full.length > LIMITS.text) warn(`${what} was cut to ${LIMITS.text} characters.`)
    return full.slice(0, LIMITS.text)
  }
  const first = <T>(rows: T[], max: number, what: string) => {
    if (rows.length > max) warn(`Only the first ${max} of ${rows.length} ${what} are sent.`)
    return rows.slice(0, max)
  }
  const numbers = await required('numbers.json')
  const methods: {module: string; picture: Picture}[] = []
  const measures: Record<string, ReturnType<typeof measure>> = {}
  for (const [module, found] of Object.entries<Json>(numbers.modules ?? {})) {
    if (found.picture) methods.push({module, picture: await upload(resolve(dir, found.picture))})
    for (const [key, value] of Object.entries<Json>(found.measures ?? {}))
      measures[`${module}/${key}`] = measure(value, numbers.limits?.[key]?.limit ?? null)
  }
  const defects: Json[] = await required('defects.json')
  const diagnosis: Json[] = (await json(join(dir, 'diagnosis.json')))?.findings ?? []
  const findings = []
  for (const [index, d] of first([...defects, ...diagnosis], LIMITS.findings, 'findings').entries()) {
    const key = d.measure ?? d.module
    const known = measures[`${d.module}/${key}`]
    findings.push({
      // Both lists count from one; the merged list has one order.
      rank: index + 1,
      ruleId: d.ruleId,
      module: d.module,
      measure: String(key),
      what: cut(d.what, `Finding ${index + 1}: what`),
      fix: cut(d.fix, `Finding ${index + 1}: fix`),
      region: box(d.region),
      value: known?.value ?? d.value ?? null,
      limit: known?.limit ?? d.limit ?? null,
      unit: String(known?.unit ?? d.unit ?? ''),
      ...(d.findingId && {findingId: d.findingId}),
      ...(d.source && {source: d.source}),
      ...(d.grade !== undefined && {grade: d.grade}),
      ...(d.picture && {picture: await upload(resolve(dir, d.picture))}),
      ...(d.evidence && {evidence: d.evidence.map((e: Json) => ({...e, region: box(e.region)}))}),
      ...(d.cause && {cause: d.cause}),
      ...(d.repair && {repair: d.repair}),
    })
  }
  const remeasured = await json(join(dir, 'remeasured.json'))
  return {
    methods: first(methods, LIMITS.methods, 'methods'),
    findings,
    measures: Object.fromEntries(first(Object.entries(measures), LIMITS.measures, 'measures')),
    ...(remeasured?.round && {
      remeasured: {
        round: remeasured.round,
        findings: first<Json>(remeasured.findings, LIMITS.findings, 'remeasured findings').map((f, index) => ({
          findingId: f.findingId,
          ruleId: f.ruleId,
          what: cut(f.what, `Remeasured ${index + 1}: what`),
          changed: cut(f.changed, `Remeasured ${index + 1}: changed`),
          state: f.state,
          places: first<Json>(f.places ?? [], LIMITS.places, 'places'),
        })),
      },
    }),
  }
}
