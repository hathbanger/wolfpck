import type { Pack } from '../store.ts'

export function migrateApps(p: Pack) {
  p.db.exec(`
    CREATE TABLE IF NOT EXISTS apps(id TEXT PRIMARY KEY,title TEXT NOT NULL,builder TEXT NOT NULL REFERENCES agents,origin TEXT NOT NULL REFERENCES threads);
    CREATE TABLE IF NOT EXISTS app_builds(id TEXT PRIMARY KEY,app TEXT NOT NULL REFERENCES apps,builder TEXT NOT NULL,thread TEXT NOT NULL,task TEXT,base TEXT,status TEXT NOT NULL,package TEXT NOT NULL,version TEXT,diagnostics TEXT NOT NULL DEFAULT '',created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS app_versions(id TEXT NOT NULL,app TEXT NOT NULL REFERENCES apps,package TEXT NOT NULL,bundle TEXT NOT NULL,compiled TEXT NOT NULL,preview TEXT NOT NULL,created INTEGER NOT NULL,PRIMARY KEY(app,id));
    CREATE TABLE IF NOT EXISTS app_installs(app TEXT PRIMARY KEY REFERENCES apps,version TEXT,enabled INTEGER NOT NULL DEFAULT 1,grants TEXT NOT NULL DEFAULT '[]',state TEXT NOT NULL DEFAULT '{}',revision INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS app_history(id INTEGER PRIMARY KEY,app TEXT,version TEXT,thread TEXT,event TEXT,at INTEGER);
    CREATE TABLE IF NOT EXISTS app_pins(app TEXT REFERENCES apps,thread TEXT REFERENCES threads,PRIMARY KEY(app,thread));
    CREATE TABLE IF NOT EXISTS app_preferences(app TEXT REFERENCES apps,thread TEXT REFERENCES threads,value TEXT NOT NULL,PRIMARY KEY(app,thread));
    CREATE TABLE IF NOT EXISTS app_selections(app TEXT,thread TEXT,id TEXT,revision TEXT,PRIMARY KEY(app,thread));
    CREATE TABLE IF NOT EXISTS app_requests(app TEXT,version TEXT,thread TEXT,id TEXT,operation TEXT,result TEXT,task TEXT REFERENCES tasks,at INTEGER,PRIMARY KEY(app,thread,id));
    CREATE TABLE IF NOT EXISTS app_sources(member TEXT,source TEXT,scope TEXT,records TEXT,checked INTEGER,attempt INTEGER,error TEXT,PRIMARY KEY(member,source));
    CREATE TABLE IF NOT EXISTS watch_details(watch TEXT PRIMARY KEY REFERENCES github_watches,provider_id TEXT,repository_id TEXT,attempt INTEGER,errors INTEGER NOT NULL DEFAULT 0,policy TEXT NOT NULL DEFAULT 'milestones',minutes INTEGER NOT NULL DEFAULT 15,assist INTEGER NOT NULL DEFAULT 0,window_start INTEGER NOT NULL DEFAULT 0,used INTEGER NOT NULL DEFAULT 0,last_task INTEGER NOT NULL DEFAULT 0,failed_tasks INTEGER NOT NULL DEFAULT 0);
    CREATE UNIQUE INDEX IF NOT EXISTS canonical_github_identity ON watch_details(provider_id) WHERE provider_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS watch_subscribers(watch TEXT REFERENCES github_watches,thread TEXT REFERENCES threads,PRIMARY KEY(watch,thread));
    CREATE TABLE IF NOT EXISTS watch_events(id INTEGER PRIMARY KEY,watch TEXT REFERENCES github_watches,stamp TEXT,detail TEXT,at INTEGER,task TEXT,UNIQUE(watch,stamp));
    CREATE TABLE IF NOT EXISTS watch_attempts(task TEXT PRIMARY KEY,at INTEGER NOT NULL);
    PRAGMA user_version=47;
  `)
}

export function migrateAppAccess(p: Pack) {
  p.db.exec(`
    CREATE TABLE IF NOT EXISTS app_build_assignments(task TEXT PRIMARY KEY REFERENCES tasks,draft TEXT NOT NULL REFERENCES app_builds);
    CREATE TABLE IF NOT EXISTS watch_assist_reset(watch TEXT PRIMARY KEY REFERENCES github_watches,at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS app_state_scope(app TEXT PRIMARY KEY REFERENCES apps,resources TEXT NOT NULL,origin TEXT);
    CREATE INDEX IF NOT EXISTS app_jobs_by_task ON app_requests(task);
    CREATE INDEX IF NOT EXISTS watch_tasks_by_task ON watch_events(task);
    CREATE INDEX IF NOT EXISTS app_builds_by_app ON app_builds(app,created);
    PRAGMA user_version=48;
  `)
}

export function migrateWatchFeedback(p: Pack) {
  p.db.exec(`
    CREATE TABLE IF NOT EXISTS watch_feedback(watch TEXT PRIMARY KEY REFERENCES github_watches,event INTEGER NOT NULL REFERENCES watch_events,detail TEXT NOT NULL,url TEXT);
    CREATE TABLE IF NOT EXISTS watch_feedback_reads(watch TEXT REFERENCES github_watches,thread TEXT REFERENCES threads,event INTEGER NOT NULL,PRIMARY KEY(watch,thread));
    PRAGMA user_version=49;
  `)
}

export function migrateWatchCare(p: Pack) {
  p.db.exec(`
    CREATE TABLE IF NOT EXISTS watch_care(watch TEXT PRIMARY KEY REFERENCES github_watches, signature TEXT NOT NULL DEFAULT '', feedback TEXT NOT NULL DEFAULT '', task TEXT REFERENCES tasks, topic TEXT, attempts INTEGER NOT NULL DEFAULT 0, next_work INTEGER NOT NULL DEFAULT 0, disposition TEXT, note TEXT);
    CREATE TABLE IF NOT EXISTS watch_care_jobs(task TEXT PRIMARY KEY REFERENCES tasks, watch TEXT NOT NULL REFERENCES github_watches, feedback TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS watch_care_alerts(watch TEXT REFERENCES github_watches,evidence TEXT,impact TEXT,PRIMARY KEY(watch,evidence,impact));
    CREATE TABLE IF NOT EXISTS app_upgrades(name TEXT PRIMARY KEY);
    INSERT OR IGNORE INTO app_upgrades SELECT 'babysitting' WHERE EXISTS
      (SELECT 1 FROM app_installs WHERE app IN ('babysitting','pr-desk') AND version IS NOT NULL);
    PRAGMA user_version=50;
  `)
}

export function migrateWatchMerge(p: Pack) {
  p.db.exec(`
    CREATE TABLE IF NOT EXISTS watch_merge(
      watch TEXT PRIMARY KEY REFERENCES github_watches, consent TEXT NOT NULL, base TEXT NOT NULL,
      detail TEXT NOT NULL, checked INTEGER, head TEXT
    );
    CREATE TRIGGER IF NOT EXISTS clear_watch_merge AFTER UPDATE OF member,thread,status ON github_watches
      WHEN new.status!='watching' OR new.member!=old.member OR new.thread!=old.thread
      BEGIN DELETE FROM watch_merge WHERE watch=new.id; END;
    UPDATE github_watches SET next_at=min(next_at,unixepoch()*1000)
      WHERE status='watching' AND id IN (SELECT watch FROM watch_care WHERE disposition='waiting' AND attempts=1
        AND next_work > unixepoch()*1000+3600000);
    UPDATE watch_care SET next_work=min(next_work,(SELECT next_at FROM github_watches WHERE id=watch_care.watch))
      WHERE disposition='waiting' AND attempts=1 AND watch IN (SELECT id FROM github_watches WHERE status='watching');
    PRAGMA user_version=51;
  `)
}
