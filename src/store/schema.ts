// The tables of both roles. A migration that has been released never changes; add a new one instead.

export type Migration = { id: number; name: string; sql: string };

export const MIGRATIONS: readonly Migration[] = [{
  id: 1,
  name: 'revisions, positions and access',
  sql: `
-- The one row about this node. Positions and runs: section 3 of the Home-Facade API.
CREATE TABLE node (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  node TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('home', 'facade')),
  seq INTEGER NOT NULL,          -- the last used position in the own log
  pos INTEGER NOT NULL,          -- the last used DAV counter
  paired INTEGER NOT NULL CHECK (paired IN (0, 1)),
  filled INTEGER NOT NULL CHECK (filled IN (0, 1)), -- 0 until a Facade ends its first full exchange
  processed TEXT,                -- the peer's log, applied up to here
  confirmed TEXT,                -- the own log, processed by the peer up to here
  pruned INTEGER NOT NULL        -- log entries up to this seq are gone
) STRICT;

CREATE TABLE runs (
  run TEXT PRIMARY KEY,
  first INTEGER NOT NULL UNIQUE,
  last INTEGER NOT NULL CHECK (last >= first)
) STRICT, WITHOUT ROWID;

CREATE TABLE peer_runs (
  run TEXT PRIMARY KEY,
  first INTEGER,                 -- first and last are from the peer's latest run table,
  last INTEGER,                  -- or null when the run is not in it
  processed INTEGER NOT NULL DEFAULT 0 -- the highest seq ever processed
) STRICT, WITHOUT ROWID;

CREATE TABLE revisions (
  id INTEGER PRIMARY KEY,        -- order of arrival
  rev TEXT NOT NULL UNIQUE,
  collection TEXT NOT NULL,
  object TEXT NOT NULL,
  -- Only 'held' ones take part in section 7. 'removed': in the history of a removed collection.
  place TEXT NOT NULL CHECK (place IN ('held', 'quarantined', 'removed')),
  mark TEXT NOT NULL,
  key TEXT NOT NULL,
  replaces TEXT NOT NULL,        -- marks in their order, joined by commas
  kind TEXT NOT NULL CHECK (kind IN ('item', 'props', 'deleted')),
  time INTEGER NOT NULL,
  uid_tag TEXT,
  shared INTEGER,                -- since when the peer has it (7.4). Without a peer: since it exists
  sealed BLOB NOT NULL CHECK (length(sealed) > 0)
) STRICT;
CREATE INDEX revisions_object ON revisions (collection, object);
CREATE INDEX revisions_mark ON revisions (collection, mark);

-- The marks of held revisions only: a mark in here makes a revision replaced.
CREATE TABLE replaces (
  collection TEXT NOT NULL,
  mark TEXT NOT NULL,
  rev TEXT NOT NULL REFERENCES revisions (rev) ON DELETE CASCADE,
  PRIMARY KEY (collection, mark, rev)
) STRICT, WITHOUT ROWID;
CREATE INDEX replaces_rev ON replaces (rev);

-- Entries that the peer has not confirmed. They keep their revision from being deleted.
CREATE TABLE log (
  seq INTEGER PRIMARY KEY,
  run TEXT NOT NULL REFERENCES runs (run),
  type TEXT NOT NULL,
  rev TEXT REFERENCES revisions (rev) DEFERRABLE INITIALLY DEFERRED,
  data TEXT,                     -- JSON of every other type of entry
  CHECK ((type = 'revision') = (rev IS NOT NULL)),
  CHECK ((rev IS NULL) = (data IS NOT NULL))
) STRICT;
CREATE INDEX log_rev ON log (rev) WHERE rev IS NOT NULL;

CREATE TABLE collections (
  id TEXT PRIMARY KEY,
  home TEXT,                     -- the latest positions that changed it (11.1)
  facade TEXT,
  floor INTEGER NOT NULL DEFAULT 0 -- older tokens miss an object that the clean-up removed
) STRICT, WITHOUT ROWID;

-- What apps see. Follows from the held revisions; written only by updateShown and the clean-up.
CREATE TABLE objects (
  collection TEXT NOT NULL REFERENCES collections (id),
  object TEXT NOT NULL,
  pos INTEGER NOT NULL,          -- the last change
  shown TEXT REFERENCES revisions (rev) DEFERRABLE INITIALLY DEFERRED,
  holder TEXT REFERENCES revisions (rev) DEFERRABLE INITIALLY DEFERRED, -- a revision with the name
  uid_tag TEXT,                  -- of the shown item
  visible INTEGER NOT NULL CHECK (visible IN (0, 1)), -- 0: nothing shown, deleted, or hidden (7.3)
  PRIMARY KEY (collection, object)
) STRICT, WITHOUT ROWID;
CREATE INDEX objects_pos ON objects (collection, pos);
CREATE INDEX objects_uid ON objects (collection, uid_tag) WHERE uid_tag IS NOT NULL;
CREATE INDEX objects_shown ON objects (shown);
CREATE INDEX objects_holder ON objects (holder);

-- Home: every quarantined revision, and whether the Facade knows. Facade: removed for good.
CREATE TABLE rejected (
  rev TEXT PRIMARY KEY,
  reported INTEGER NOT NULL DEFAULT 0 CHECK (reported IN (0, 1))
) STRICT, WITHOUT ROWID;

-- Forever: these IDs never become valid again.
CREATE TABLE removed (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('device', 'collection'))
) STRICT, WITHOUT ROWID;

CREATE TABLE devices (
  device TEXT PRIMARY KEY,
  version INTEGER NOT NULL,
  verifier TEXT NOT NULL UNIQUE,
  keyring TEXT NOT NULL,
  unlock BLOB                    -- Home only
) STRICT;

CREATE TABLE ready_keys (        -- keys with a key-ready entry
  key TEXT PRIMARY KEY,
  collection TEXT NOT NULL
) STRICT, WITHOUT ROWID;

-- Home only, from here on. Paths and roots stay forever, also of removed collections.
CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE
) STRICT, WITHOUT ROWID;

CREATE TABLE paths (
  path TEXT PRIMARY KEY,
  collection TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL CHECK (type IN ('calendar', 'contacts')),
  index_root TEXT NOT NULL
) STRICT, WITHOUT ROWID;

CREATE TABLE seal_roots (
  collection TEXT NOT NULL REFERENCES paths (collection),
  ord INTEGER NOT NULL,          -- the highest is the newest
  key TEXT NOT NULL UNIQUE,
  root TEXT NOT NULL,
  PRIMARY KEY (collection, ord)
) STRICT, WITHOUT ROWID;
`,
}, {
  id: 3,
  name: 'link',
  sql: `
-- The one row about the link itself. Each column holds JSON.
CREATE TABLE link (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  credential TEXT,               -- own certificate and private key
  peer TEXT,                     -- Home: address, pin and node of the Facade
  pairing TEXT,                  -- Facade: section 8.2
  certificate TEXT               -- HTTPS for apps (8.6), a different shape for each role
) STRICT;

-- Pages of a full exchange that have no effect yet (8.5). Thrown away at the next hello.
CREATE TABLE aside (
  id INTEGER PRIMARY KEY,
  page TEXT NOT NULL             -- JSON: a page of 'all' on Home, of 'merge' on a Facade
) STRICT;

-- Home only, from here on. What a full exchange must remember across a restart (8.5, 10.1). JSON.
CREATE TABLE exchange (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  waiting TEXT,                  -- { merged, facade }: the answer to 'resume' is missing
  noticed TEXT,                  -- { processed, collections }: known when the rollback was noticed
  decided TEXT                   -- { processed }: the rollback for which access was decided
) STRICT;

-- Revisions sent in 'merge'. They are shared once 'resume' was applied.
CREATE TABLE merge_sent (
  rev TEXT PRIMARY KEY REFERENCES revisions (rev) ON DELETE CASCADE
) STRICT, WITHOUT ROWID;

-- Where the records of both nodes differed after a rollback (10.1). NULL: no access.
CREATE TABLE access_differences (
  device TEXT NOT NULL,
  collection TEXT NOT NULL,
  home TEXT CHECK (home IN ('read', 'write')),
  facade TEXT CHECK (facade IN ('read', 'write')),
  result TEXT CHECK (result IN ('read', 'write')),
  time INTEGER NOT NULL,
  PRIMARY KEY (device, collection)
) STRICT, WITHOUT ROWID;

-- Devices that only the Facade knew. They were removed (10.1).
CREATE TABLE lost_devices (
  device TEXT PRIMARY KEY,
  time INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
`,
}, {
  id: 4,
  name: 'refused edits',
  sql: `
-- Edits that apps lost with 412 (amendment 14). Not revisions: sections 7.2 to 7.4 never look here.
CREATE TABLE refused (
  rev TEXT PRIMARY KEY,          -- the position at which its node refused it
  collection TEXT NOT NULL,
  object TEXT NOT NULL,
  key TEXT NOT NULL,
  time INTEGER NOT NULL,         -- of the edit, by the clock of its node
  uid_tag TEXT,
  device TEXT NOT NULL,          -- can be removed by now
  account TEXT,                  -- Home only: whose device it was. NULL: not known any more
  learned INTEGER NOT NULL,      -- since when this node has it. On Home the days of the setting count from here
  -- Facade only: its entry in the log. Both go together, so nothing is left once Home has confirmed it.
  entry INTEGER UNIQUE REFERENCES log (seq) ON DELETE CASCADE,
  sealed BLOB NOT NULL CHECK (length(sealed) > 0)
) STRICT;
CREATE INDEX refused_object ON refused (collection, object);
CREATE INDEX refused_uid ON refused (collection, uid_tag) WHERE uid_tag IS NOT NULL;
CREATE INDEX refused_learned ON refused (learned);
`,
}];
