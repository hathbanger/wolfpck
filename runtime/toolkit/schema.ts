export const toolkitSchema = `
CREATE TABLE IF NOT EXISTS kit_settings (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, budget INTEGER NOT NULL, origin TEXT NOT NULL DEFAULT '', interactions INTEGER NOT NULL DEFAULT 0, retention INTEGER NOT NULL DEFAULT 7);
INSERT OR IGNORE INTO kit_settings(id,revision,budget) VALUES(1,1,64);
CREATE TABLE IF NOT EXISTS kit_disabled(tool TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS kit_denials(member TEXT REFERENCES agents, resource TEXT, PRIMARY KEY(member,resource));
CREATE TABLE IF NOT EXISTS kit_sources(id TEXT PRIMARY KEY,kind TEXT NOT NULL,label TEXT NOT NULL,location TEXT NOT NULL, device INTEGER,inode INTEGER, owner TEXT REFERENCES agents, state TEXT NOT NULL DEFAULT 'queued', branch TEXT, commit_hash TEXT, revision TEXT, indexed INTEGER, issue TEXT, UNIQUE(kind,location));
CREATE TABLE IF NOT EXISTS kit_jobs(id TEXT PRIMARY KEY, source TEXT REFERENCES kit_sources ON DELETE CASCADE, state TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0,total INTEGER NOT NULL DEFAULT 0,created INTEGER NOT NULL,finished INTEGER);
CREATE UNIQUE INDEX IF NOT EXISTS kit_one_job ON kit_jobs(source) WHERE state IN ('queued','running');
CREATE TABLE IF NOT EXISTS kit_files(source TEXT REFERENCES kit_sources ON DELETE CASCADE,path TEXT,hash TEXT NOT NULL,body TEXT NOT NULL, stamp INTEGER NOT NULL, PRIMARY KEY(source,path));
CREATE TABLE IF NOT EXISTS kit_chunks(source TEXT,path TEXT,line INTEGER, text TEXT NOT NULL,vector BLOB,model TEXT,PRIMARY KEY(source,path,line),FOREIGN KEY(source,path) REFERENCES kit_files ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS kit_vectors(source TEXT REFERENCES kit_sources ON DELETE CASCADE,hash TEXT,model TEXT,vector BLOB NOT NULL,PRIMARY KEY(source,hash,model));
CREATE TABLE IF NOT EXISTS kit_memory(id TEXT PRIMARY KEY,author TEXT REFERENCES agents,visibility TEXT NOT NULL,head INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS kit_versions(memory TEXT REFERENCES kit_memory,version INTEGER,editor TEXT NOT NULL,kind TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL,state TEXT NOT NULL,origin TEXT NOT NULL,at INTEGER NOT NULL,change TEXT NOT NULL,PRIMARY KEY(memory,version));
CREATE TABLE IF NOT EXISTS kit_receipts(member TEXT,session TEXT,root TEXT,token TEXT,fingerprint TEXT NOT NULL,kind TEXT NOT NULL,result TEXT NOT NULL,PRIMARY KEY(member,session,root,token));
CREATE TABLE IF NOT EXISTS kit_activity(id TEXT PRIMARY KEY, actor TEXT NOT NULL,member TEXT REFERENCES agents,profile TEXT NOT NULL,session TEXT NOT NULL,run TEXT NOT NULL,root TEXT NOT NULL,tool TEXT NOT NULL,provider TEXT NOT NULL,config INTEGER NOT NULL,at INTEGER NOT NULL,finished INTEGER,outcome TEXT NOT NULL,evidence TEXT NOT NULL DEFAULT '[]');
CREATE INDEX IF NOT EXISTS kit_usage ON kit_activity(root,at);
CREATE TABLE IF NOT EXISTS kit_evidence(id TEXT PRIMARY KEY, invocation TEXT NOT NULL REFERENCES kit_activity,member TEXT NOT NULL,session TEXT NOT NULL,kind TEXT NOT NULL,bytes BLOB NOT NULL,expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS kit_docs(source TEXT REFERENCES kit_sources ON DELETE CASCADE,package TEXT,version TEXT,hash TEXT,body TEXT NOT NULL,at INTEGER NOT NULL,PRIMARY KEY(source,package));
INSERT OR IGNORE INTO kit_sources(id,kind,label,location) VALUES('vault','vault','Knowledge Vault','vault');
CREATE TABLE IF NOT EXISTS kit_connector(id TEXT PRIMARY KEY,org TEXT NOT NULL,project TEXT NOT NULL,ref TEXT NOT NULL REFERENCES grants);
CREATE TABLE IF NOT EXISTS kit_provenance(invocation TEXT PRIMARY KEY REFERENCES kit_activity,refs TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS kit_profiles(member TEXT PRIMARY KEY REFERENCES agents,profile TEXT NOT NULL UNIQUE);
INSERT OR IGNORE INTO kit_profiles SELECT id,id FROM agents;
CREATE TRIGGER IF NOT EXISTS kit_new_profile AFTER INSERT ON agents BEGIN INSERT INTO kit_profiles VALUES(new.id,new.id); END;
CREATE TABLE IF NOT EXISTS kit_epoch(member TEXT REFERENCES agents,resource TEXT,epoch INTEGER NOT NULL,PRIMARY KEY(member,resource));
CREATE TABLE IF NOT EXISTS kit_exposure(context TEXT,member TEXT,resource TEXT,epoch INTEGER NOT NULL,PRIMARY KEY(context,member,resource,epoch));
DROP VIEW IF EXISTS expired_context;
CREATE VIEW expired_context AS SELECT s.* FROM source_context s LEFT JOIN knowledge_docs d ON d.id=s.doc AND d.active=1 AND d.head=s.version AND d.name=s.name WHERE d.id IS NULL
 UNION ALL SELECT x.context,'','','' FROM kit_exposure x JOIN kit_epoch e ON x.member=e.member AND x.resource=e.resource WHERE x.epoch<e.epoch;
PRAGMA user_version=18;
`

export const integrationMigration = `
CREATE TABLE IF NOT EXISTS kit_integrations(tool TEXT PRIMARY KEY, target TEXT NOT NULL, revision TEXT NOT NULL, checked INTEGER, health TEXT, detail TEXT);
PRAGMA user_version=36;`

export const chromeReceiptMigration = `
CREATE TABLE IF NOT EXISTS kit_chrome_receipts (
  invocation TEXT PRIMARY KEY REFERENCES kit_activity(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('observation','action')),
  ref TEXT NOT NULL,
  target TEXT,
  UNIQUE(kind,ref)
);
PRAGMA user_version=84;`

export const windowReceiptMigration = `
CREATE TABLE IF NOT EXISTS kit_window_receipts (
  invocation TEXT PRIMARY KEY REFERENCES kit_activity(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('observation','action')),
  ref TEXT NOT NULL,
  target TEXT NOT NULL,
  UNIQUE(kind,ref)
);
PRAGMA user_version=86;`

// Completed calls write provenance with their receipts. A desktop action can
// also save a separate observation receipt solely for proof and further input.
export const toolCallActivity = `not (
  k.tool in ('computer.chrome','computer.window')
  and not exists(select 1 from kit_provenance where invocation=k.id)
  and (exists(select 1 from kit_chrome_receipts where invocation=k.id and kind='observation')
    or exists(select 1 from kit_window_receipts where invocation=k.id and kind='observation'))
)`
