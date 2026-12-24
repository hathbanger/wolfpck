const { randomUUID } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const { zoomSizes } = require('./zoom.cjs')

function openProfilePreferences(profile) {
  fs.mkdirSync(profile, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(path.join(profile, 'preferences.sqlite'))
  const appearance = path.join(profile, 'appearance')
  const muted = path.join(profile, 'desktop-notifications-off')
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS desktop_preferences (
      id INTEGER PRIMARY KEY CHECK(id=1),
      theme TEXT NOT NULL CHECK(theme IN ('system','light','dark')),
      notifications INTEGER NOT NULL CHECK(notifications IN (0,1)))`)
    db.exec(`CREATE TABLE IF NOT EXISTS desktop_zoom (
      id INTEGER PRIMARY KEY CHECK(id=1), size TEXT NOT NULL)`)
    db.exec(`CREATE TABLE IF NOT EXISTS desktop_app_access (
      pack TEXT NOT NULL, thread TEXT NOT NULL, app TEXT NOT NULL,
      PRIMARY KEY (pack, thread, app))`)
    db.exec(`CREATE TABLE IF NOT EXISTS desktop_x_submissions (
      receipt TEXT PRIMARY KEY, created INTEGER NOT NULL)`)
    db.exec(`CREATE TABLE IF NOT EXISTS desktop_composer_sends (
      slot TEXT PRIMARY KEY, envelope TEXT NOT NULL, key TEXT NOT NULL)`)
    db.exec(`CREATE TABLE IF NOT EXISTS desktop_navigation (
      scope TEXT PRIMARY KEY, pack TEXT NOT NULL, page TEXT NOT NULL, thread TEXT NOT NULL, maintenance INTEGER NOT NULL)`)
    db.exec(`CREATE TABLE IF NOT EXISTS desktop_pack_navigation (
      scope TEXT NOT NULL, pack TEXT NOT NULL, page TEXT NOT NULL, thread TEXT NOT NULL, PRIMARY KEY (scope, pack))`)
    db.exec(`CREATE TABLE IF NOT EXISTS desktop_pending_drafts (
      scope TEXT NOT NULL, pack TEXT NOT NULL, thread TEXT NOT NULL, edit TEXT NOT NULL, value TEXT,
      PRIMARY KEY (scope, pack, thread))`)
    db.exec(`CREATE TABLE IF NOT EXISTS desktop_issue_locations (
      scope TEXT NOT NULL, pack TEXT NOT NULL, workspace TEXT NOT NULL, number TEXT NOT NULL, edit TEXT NOT NULL,
      PRIMARY KEY (scope, pack, workspace));
      CREATE TABLE IF NOT EXISTS desktop_issue_drafts (
        scope TEXT NOT NULL, pack TEXT NOT NULL, workspace TEXT NOT NULL, number TEXT NOT NULL, edit TEXT NOT NULL, draft TEXT NOT NULL,
        PRIMARY KEY (scope, pack, workspace, number));`)
    db.exec(`PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS desktop_file_drafts (
        scope TEXT NOT NULL, pack TEXT NOT NULL, thread TEXT NOT NULL,
        key TEXT NOT NULL, files TEXT NOT NULL, pending TEXT,
        PRIMARY KEY (scope, pack, thread));
      CREATE TABLE IF NOT EXISTS desktop_chief_handoffs (
        scope TEXT NOT NULL, pack TEXT NOT NULL, key TEXT NOT NULL, request TEXT NOT NULL,
        PRIMARY KEY (scope, pack))`)
    if (!db.prepare('SELECT id FROM desktop_preferences').get()) {
      let theme = 'system'
      try {
        const legacy = fs.readFileSync(appearance, 'utf8').trim()
        if (['light', 'dark'].includes(legacy)) theme = legacy
      } catch (error) { if (error.code !== 'ENOENT') throw error }
      db.prepare('INSERT OR IGNORE INTO desktop_preferences VALUES(1,?,?)').run(theme, Number(!fs.existsSync(muted)))
    }
    // A crash after SQLite commits can leave the legacy files behind.
    for (const file of [appearance, muted]) fs.rmSync(file, { force: true })
    return {
      get theme() { return db.prepare('SELECT theme FROM desktop_preferences').get().theme },
      set theme(value) { db.prepare('UPDATE desktop_preferences SET theme=?').run(value) },
      get zoom() {
        const size = db.prepare('SELECT size FROM desktop_zoom').get()?.size
        return Object.hasOwn(zoomSizes, size ?? '') ? size : 'default'
      },
      set zoom(value) {
        db.prepare('INSERT INTO desktop_zoom VALUES(1,?) ON CONFLICT(id) DO UPDATE SET size=excluded.size').run(value)
      },
      get notifications() { return !!db.prepare('SELECT notifications FROM desktop_preferences').get().notifications },
      set notifications(value) { db.prepare('UPDATE desktop_preferences SET notifications=?').run(Number(value)) },
      desktopAccess({ pack, thread, app }) {
        return !!db.prepare('SELECT 1 FROM desktop_app_access WHERE pack=? AND thread=? AND app=?').get(pack, thread, app)
      },
      rememberDesktopAccess({ pack, thread, app }) {
        db.prepare('INSERT OR IGNORE INTO desktop_app_access VALUES(?,?,?)').run(pack, thread, app)
      },
      clearDesktopAccess() { db.exec('DELETE FROM desktop_app_access') },
      reserveXSubmission(receipt) {
        db.prepare('DELETE FROM desktop_x_submissions WHERE created < ?').run(Date.now() - 7 * 86400_000)
        return db.prepare('INSERT OR IGNORE INTO desktop_x_submissions VALUES(?,?)').run(receipt, Date.now()).changes === 1
      },
      reserveComposerSend({ slot, envelope, key }) {
        const created = db.prepare('INSERT OR IGNORE INTO desktop_composer_sends VALUES(?,?,?)').run(slot, envelope, key).changes === 1
        return { ...db.prepare('SELECT envelope,key FROM desktop_composer_sends WHERE slot=?').get(slot), created }
      },
      finishComposerSend({ slot, key }) {
        db.prepare('DELETE FROM desktop_composer_sends WHERE slot=? AND key=?').run(slot, key)
      },
      chiefHandoff(scope, { pack, action, key, request }) {
        if (action === 'finish') {
          db.prepare('DELETE FROM desktop_chief_handoffs WHERE scope=? AND pack=? AND key=?').run(scope,pack,key)
          return null
        }
        if (action === 'stage')
          db.prepare('INSERT OR IGNORE INTO desktop_chief_handoffs VALUES(?,?,?,?)').run(scope,pack,key,JSON.stringify(request))
        const row = db.prepare('SELECT request FROM desktop_chief_handoffs WHERE scope=? AND pack=?').get(scope,pack)
        return row ? JSON.parse(row.request) : null
      },
      readNavigation(scope) {
        const row = db.prepare('SELECT pack,page,thread,maintenance FROM desktop_navigation WHERE scope=?').get(scope)
        return row && { ...row, maintenance: !!row.maintenance }
      },
      readPackNavigation(scope, pack) {
        const row = db.prepare('SELECT pack,page,thread FROM desktop_pack_navigation WHERE scope=? AND pack=?').get(scope, pack)
        return row && { ...row, maintenance: false }
      },
      saveNavigation(scope, { pack, page, thread, maintenance, rememberPack }) {
        db.exec('BEGIN IMMEDIATE')
        try {
          db.prepare(`INSERT INTO desktop_navigation VALUES(?,?,?,?,?) ON CONFLICT(scope) DO UPDATE
            SET pack=excluded.pack,page=excluded.page,thread=excluded.thread,maintenance=excluded.maintenance`).run(scope, pack, page, thread, Number(maintenance))
          if (rememberPack && !maintenance && page !== 'Command Center')
            db.prepare(`INSERT INTO desktop_pack_navigation VALUES(?,?,?,?) ON CONFLICT(scope,pack) DO UPDATE
              SET page=excluded.page,thread=excluded.thread`).run(scope, pack, page, thread)
          db.exec('COMMIT')
        } catch (error) {
          db.exec('ROLLBACK')
          throw error
        }
      },
      readPendingDrafts(scope, pack) {
        return db.prepare('SELECT thread,value FROM desktop_pending_drafts WHERE scope=? AND pack=?').all(scope, pack)
      },
      savePendingDraft(scope, { pack, thread, edit, value }) {
        db.prepare(`INSERT INTO desktop_pending_drafts VALUES(?,?,?,?,?) ON CONFLICT(scope,pack,thread) DO UPDATE
          SET edit=excluded.edit,value=excluded.value`).run(scope, pack, thread, edit, value)
      },
      finishPendingDraft(scope, { pack, thread, edit }) {
        db.prepare('DELETE FROM desktop_pending_drafts WHERE scope=? AND pack=? AND thread=? AND edit=?').run(scope, pack, thread, edit)
      },
      readIssueLocation(scope, { pack, home, remote, repository }) {
        const workspace = JSON.stringify([home, remote, repository])
        const row = db.prepare('SELECT number,edit FROM desktop_issue_locations WHERE scope=? AND pack=? AND workspace=?')
          .get(scope, pack, workspace)
        return row ? { home, remote, repository, number: JSON.parse(row.number), edit: row.edit } : null
      },
      readIssueDraft(scope, { pack, home, remote, repository, number }) {
        const row = db.prepare('SELECT edit,draft FROM desktop_issue_drafts WHERE scope=? AND pack=? AND workspace=? AND number=?')
          .get(scope, pack, JSON.stringify([home, remote, repository]), JSON.stringify(number))
        return row ? { edit: row.edit, draft: JSON.parse(row.draft) } : null
      },
      saveIssueRecovery(scope, { pack, home, remote, repository, number, edit, draft }) {
        const address = [scope, pack, JSON.stringify([home, remote, repository]), JSON.stringify(number)]
        db.exec('BEGIN IMMEDIATE')
        try {
          db.prepare(`INSERT INTO desktop_issue_locations VALUES(?,?,?,?,?) ON CONFLICT(scope,pack,workspace) DO UPDATE
            SET number=excluded.number,edit=excluded.edit`).run(...address, edit)
          if (draft === null)
            db.prepare('DELETE FROM desktop_issue_drafts WHERE scope=? AND pack=? AND workspace=? AND number=?').run(...address)
          else
            db.prepare(`INSERT INTO desktop_issue_drafts VALUES(?,?,?,?,?,?) ON CONFLICT(scope,pack,workspace,number) DO UPDATE
              SET edit=excluded.edit,draft=excluded.draft`).run(...address, edit, JSON.stringify(draft))
          db.exec('COMMIT')
        } catch (error) {
          db.exec('ROLLBACK')
          throw error
        }
      },
      clearIssueLocation(scope, { pack, home, remote, repository, number, edit }) {
        db.prepare('DELETE FROM desktop_issue_locations WHERE scope=? AND pack=? AND workspace=? AND number=? AND edit=?')
          .run(scope, pack, JSON.stringify([home, remote, repository]), JSON.stringify(number), edit)
      },
      fileDraft(scope, { pack, thread, key, files, pending, action }) {
        const address = [scope, pack, thread]
        const row = db.prepare('SELECT key,files,pending FROM desktop_file_drafts WHERE scope=? AND pack=? AND thread=?').get(...address)
        const decode = () => row && { key: row.key, files: JSON.parse(row.files), pending: row.pending && JSON.parse(row.pending) }
        if (action === 'read') return decode() ?? null
        if ((row?.key ?? null) !== key) throw Error('The saved attachment draft changed. Reopen this chat before sending.')
        if (action === 'begin') {
          if (!row) throw Error('The attachment draft is unavailable.')
          if (row.pending) return { ...decode(), created: false }
          db.prepare('UPDATE desktop_file_drafts SET pending=? WHERE scope=? AND pack=? AND thread=?').run(JSON.stringify(pending), ...address)
          return { ...decode(), pending, created: true }
        }
        if (action === 'markRejected') {
          if (!row?.pending) throw Error('There is no attachment attempt to mark rejected.')
          const saved = decode()
          saved.pending.rejected = true
          db.prepare('UPDATE desktop_file_drafts SET pending=? WHERE scope=? AND pack=? AND thread=?').run(JSON.stringify(saved.pending), ...address)
          return saved
        }
        if (action === 'reject') {
          const next = randomUUID()
          db.prepare('UPDATE desktop_file_drafts SET key=?,pending=NULL WHERE scope=? AND pack=? AND thread=?').run(next, ...address)
          return { ...decode(), key: next, pending: null }
        }
        if (action === 'finish' || action === 'stage' && !row?.pending && !files.length) {
          db.prepare('DELETE FROM desktop_file_drafts WHERE scope=? AND pack=? AND thread=?').run(...address)
          return null
        }
        if (action !== 'stage' || row?.pending) throw Error('Retry the unconfirmed attachment before changing it.')
        const json = JSON.stringify(files)
        const { used } = db.prepare('SELECT coalesce(sum(length(files)),0) AS used FROM desktop_file_drafts').get()
        if (used - (row?.files.length ?? 0) + json.length > 64 * 1024 * 1024)
          throw Error('Desktop attachment drafts are full. Send or remove files from another draft first.')
        const next = randomUUID()
        db.prepare(`INSERT INTO desktop_file_drafts VALUES(?,?,?,?,?,NULL) ON CONFLICT(scope,pack,thread) DO UPDATE
          SET key=excluded.key,files=excluded.files`).run(...address, next, json)
        return { key: next, files, pending: null }
      },
      close() { db.close() },
    }
  } catch (error) { db.close(); throw error }
}

module.exports = { openProfilePreferences }
