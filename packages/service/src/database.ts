import { chmodSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import type { AgentEvent } from '@acc/core'

const tables = ['sessions', 'cards', 'actions', 'projects', 'components', 'edges', 'scopes', 'layout', 'settings'] as const
export type Table = (typeof tables)[number]
export type AuditRow = { at: number; kind: string; sessionId: string; detail: string }

/** A small store: every table keeps one JSON document per id. Events and the audit log have real columns. */
export class Database {
  private readonly db: DatabaseSync

  constructor(path: string) {
    this.db = new DatabaseSync(path)
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 3000;')
    for (const table of tables) this.db.exec(`CREATE TABLE IF NOT EXISTS ${table} (id TEXT PRIMARY KEY, json TEXT NOT NULL)`)
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, session TEXT NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL, stored INTEGER NOT NULL, json TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS events_by_session ON events (session, at);
      CREATE TABLE IF NOT EXISTS scope_history (session TEXT NOT NULL, revision INTEGER NOT NULL, json TEXT NOT NULL, PRIMARY KEY (session, revision));
      CREATE TABLE IF NOT EXISTS audit (n INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT NOT NULL, session TEXT NOT NULL, detail TEXT NOT NULL);
    `)
    if (path !== ':memory:' && process.platform !== 'win32') chmodSync(path, 0o600)
  }

  put(table: Table, id: string, value: unknown) {
    this.db.prepare(`INSERT INTO ${table} (id, json) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json`).run(id, JSON.stringify(value))
  }
  remove(table: Table, id: string) { this.db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id) }
  all<T>(table: Table): T[] { return this.db.prepare(`SELECT json FROM ${table}`).all().map(row => JSON.parse(row.json as string)) }
  get<T>(table: Table, id: string): T | null {
    const row = this.db.prepare(`SELECT json FROM ${table} WHERE id = ?`).get(id)
    return row ? JSON.parse(row.json as string) : null
  }

  /** Returns false when this event is already stored. */
  addEvent(event: AgentEvent, session: string): boolean {
    return this.db.prepare('INSERT OR IGNORE INTO events (id, session, kind, at, stored, json) VALUES (?, ?, ?, ?, ?, ?)')
      .run(event.eventId, session, event.kind, event.occurredAt, Date.now(), JSON.stringify(event)).changes === 1
  }
  eventsOf(session: string, limit = 200): AgentEvent[] {
    return this.db.prepare('SELECT json FROM events WHERE session = ? ORDER BY at DESC, rowid DESC LIMIT ?').all(session, limit).map(row => JSON.parse(row.json as string))
  }

  addScope(session: string, revision: number, scope: unknown) { this.db.prepare('INSERT OR REPLACE INTO scope_history (session, revision, json) VALUES (?, ?, ?)').run(session, revision, JSON.stringify(scope)) }
  scopeHistory<T>(session: string): T[] { return this.db.prepare('SELECT json FROM scope_history WHERE session = ? ORDER BY revision DESC').all(session).map(row => JSON.parse(row.json as string)) }

  audit(kind: string, sessionId: string, detail: string) { this.db.prepare('INSERT INTO audit (at, kind, session, detail) VALUES (?, ?, ?, ?)').run(Date.now(), kind, sessionId, detail) }
  auditRows(limit = 300): AuditRow[] {
    return this.db.prepare('SELECT at, kind, session AS sessionId, detail FROM audit ORDER BY n DESC LIMIT ?').all(limit) as unknown as AuditRow[]
  }

  together<T>(work: () => T): T {
    this.db.exec('BEGIN')
    try { const result = work(); this.db.exec('COMMIT'); return result }
    catch (error) { this.db.exec('ROLLBACK'); throw error }
  }

  forgetSessions(ids: string[]) {
    const list = JSON.stringify(ids)
    const isListed = (column: string) => `${column} IN (SELECT value FROM json_each(?))`
    this.together(() => {
      for (const table of ['sessions', 'scopes']) this.db.prepare(`DELETE FROM ${table} WHERE ${isListed('id')}`).run(list)
      for (const table of ['cards', 'actions']) this.db.prepare(`DELETE FROM ${table} WHERE ${isListed("json_extract(json, '$.sessionId')")}`).run(list)
      for (const table of ['events', 'scope_history', 'audit']) this.db.prepare(`DELETE FROM ${table} WHERE ${isListed('session')}`).run(list)
    })
  }

  /** Transcript events of live sessions stay, because the transcript would bring them back as new. */
  deleteOlderThan(time: number, liveIds: string[]) {
    this.db.prepare("DELETE FROM events WHERE stored < ? AND NOT (id LIKE 'read:%' AND session IN (SELECT value FROM json_each(?)))").run(time, JSON.stringify(liveIds))
  }
  deleteEverything() {
    this.together(() => { for (const table of [...tables, 'events', 'scope_history', 'audit']) this.db.exec(`DELETE FROM ${table}`) })
    this.db.exec('VACUUM')
  }
  exportAll() {
    return Object.fromEntries([...tables, 'events'].map(table => [table, this.db.prepare(`SELECT json FROM ${table}`).all().map(row => JSON.parse(row.json as string))]).concat([['audit', this.auditRows(100_000)]]))
  }
  close() { this.db.close() }
}
