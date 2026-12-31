// The local database behind `assethub agent dev`: one SQLite file per
// transcript under ~/.assethub/agent-dev. It is deliberately outside
// ~/.assethub/sessions, which is the only folder the session upload, its
// background retries and its pruning ever read.

import {createHash} from 'node:crypto'
import {chmod, open} from 'node:fs/promises'
import {join} from 'node:path'
import type {DatabaseSync} from 'node:sqlite'

import {PRIVATE_FILE_MODE, ensurePrivateDir} from '../hooks/paths.js'
import type {HookClient} from '../hooks/types.js'
import type {Activity, RecordedActivity} from './activity.js'

/** Raise when stored activity must be read again, for example after a masking change. */
const FORMAT_VERSION = 1
const SQLITE_BUSY = 5

export const agentDevRoot = (home: string): string => join(home, '.assethub', 'agent-dev')

/** How far a transcript has been recorded. */
export type Position = {
  /** Everything before this byte is recorded; always the end of a line. */
  offset: number
  /** Hash of the head and cursor windows, to notice transcript replacement. */
  headBytes: number
  headHash: string
  /** Complete lines that could not be read. */
  skipped: number
  /** Goes up when the transcript was replaced and recording started over. */
  epoch: number
}

export type ActivityStore = {
  path: string
  position: () => Position
  /** Save activities together with the position they bring the recording to. */
  append: (activities: Activity[], position: Position) => void
  /** Forget everything recorded, because the transcript was replaced. */
  restart: () => void
  after: (seq: number, limit: number) => RecordedActivity[]
  close: () => void
}

// Node 22 still announces node:sqlite as experimental on every start.
const loadSqlite = async (): Promise<typeof import('node:sqlite')> => {
  const emitWarning = process.emitWarning
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    if (String(warning).includes('SQLite is an experimental feature')) return
    ;(emitWarning as (...args: unknown[]) => void).call(process, warning, ...rest)
  }) as typeof process.emitWarning
  try {
    return await import('node:sqlite')
  } finally {
    process.emitWarning = emitWarning
  }
}

const errcode = (error: unknown): unknown => (error as {errcode?: unknown} | undefined)?.errcode

export const openActivityStore = async (options: {
  home: string
  client: HookClient
  /** Resolved path of the transcript; only its hash is stored. */
  transcriptPath: string
  fileId?: string
  sessionId?: string
}): Promise<ActivityStore> => {
  const root = agentDevRoot(options.home)
  await ensurePrivateDir(root)
  const key = createHash('sha256').update(options.transcriptPath).update('\0').update(options.fileId ?? '').update('\0').update(options.sessionId ?? '').digest('hex').slice(0, 32)
  const path = join(root, `${options.client}-${key}.sqlite`)
  // SQLite would create the file with the default mode; it copies this one to its journal.
  await (await open(path, 'a', PRIVATE_FILE_MODE)).close()
  await chmod(path, PRIVATE_FILE_MODE)

  const {DatabaseSync} = await loadSqlite()
  const db: DatabaseSync = new DatabaseSync(path)
  try {
    // The exclusive lock is held until close, and released by the system after
    // a crash: two commands can never record the same session.
    db.exec('PRAGMA locking_mode = EXCLUSIVE; PRAGMA secure_delete = ON; BEGIN EXCLUSIVE')
    const version = (db.prepare('PRAGMA user_version').get() as {user_version: number}).user_version
    if (version !== FORMAT_VERSION) {
      db.exec(`
        DROP TABLE IF EXISTS activity;
        DROP TABLE IF EXISTS position;
        CREATE TABLE activity (seq INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT NOT NULL);
        CREATE TABLE position (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          offset INTEGER NOT NULL, headBytes INTEGER NOT NULL, headHash TEXT NOT NULL,
          skipped INTEGER NOT NULL, epoch INTEGER NOT NULL
        );
        INSERT INTO position VALUES (1, 0, 0, '', 0, 1);
        PRAGMA user_version = ${FORMAT_VERSION};
      `)
    }
    db.exec('COMMIT')
  } catch (error) {
    db.close()
    if (errcode(error) === SQLITE_BUSY) throw new Error('This session is already being recorded by another `assethub agent dev`.')
    throw new Error(`The local recording cannot be opened. Delete ${path} and try again.`)
  }

  const readPosition = db.prepare('SELECT offset, headBytes, headHash, skipped, epoch FROM position')
  const writePosition = db.prepare('UPDATE position SET offset = ?, headBytes = ?, headHash = ?, skipped = ?, epoch = ?')
  const insert = db.prepare('INSERT INTO activity (data) VALUES (?)')
  const select = db.prepare('SELECT seq, data FROM activity WHERE seq > ? ORDER BY seq LIMIT ?')

  const transaction = (work: () => void): void => {
    db.exec('BEGIN')
    try {
      work()
      db.exec('COMMIT')
    } catch (error) {
      try {
        db.exec('ROLLBACK')
      } catch {
        // a full disk can already have rolled it back
      }
      throw error
    }
  }
  const position = (): Position => ({...(readPosition.get() as Position)})
  const move = (to: Position): void => {
    writePosition.run(to.offset, to.headBytes, to.headHash, to.skipped, to.epoch)
  }

  return {
    path,
    position,
    append: (activities, to) =>
      transaction(() => {
        for (const activity of activities) insert.run(JSON.stringify(activity))
        move(to)
      }),
    restart: () =>
      transaction(() => {
        db.exec('DELETE FROM activity')
        move({offset: 0, headBytes: 0, headHash: '', skipped: 0, epoch: position().epoch + 1})
      }),
    after: (seq, limit) =>
      (select.all(seq, limit) as {seq: number; data: string}[]).map(row => ({...(JSON.parse(row.data) as Activity), seq: row.seq})),
    close: () => db.close(),
  }
}
