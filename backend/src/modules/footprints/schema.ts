/**
 * 足迹 v2 storage. Coordinates are WGS-84 and live only in the main private
 * database; nothing here is ever handed to an AI tool (see ai/tools.ts).
 */
export const footprintsMigration = {
  id: 'footprints_v2',
  sql: `
CREATE TABLE footprint_points (
  owner_id    TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  ts          INTEGER NOT NULL,
  lat         REAL NOT NULL,
  lng         REAL NOT NULL,
  accuracy_m  REAL,
  speed_mps   REAL,
  source      TEXT NOT NULL CHECK (source IN ('overland','owntracks','demo')),
  downsampled INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (owner_id, ts)
) WITHOUT ROWID;

CREATE TABLE footprint_places (
  id         TEXT PRIMARY KEY,
  owner_id   TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  lat        REAL NOT NULL,
  lng        REAL NOT NULL,
  radius_m   INTEGER NOT NULL DEFAULT 80,
  kind       TEXT NOT NULL CHECK (kind IN ('home','dorm','custom')),
  blur       INTEGER NOT NULL DEFAULT 0,
  version    INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX footprint_places_owner ON footprint_places(owner_id);

CREATE TABLE footprint_pois (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  kind        TEXT NOT NULL,
  lat         REAL NOT NULL,
  lng         REAL NOT NULL,
  room_prefix TEXT
);

CREATE TABLE footprint_trips (
  id               TEXT PRIMARY KEY,
  owner_id         TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  title            TEXT NOT NULL,
  title_from_owner INTEGER NOT NULL DEFAULT 0,
  start_date       TEXT NOT NULL,
  end_date         TEXT NOT NULL,
  city_id          TEXT NOT NULL,
  origin           TEXT NOT NULL CHECK (origin IN ('auto','mail','manual')),
  hidden           INTEGER NOT NULL DEFAULT 0,
  auto_key         TEXT,
  version          INTEGER NOT NULL DEFAULT 1,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL,
  UNIQUE (owner_id, auto_key)
);
CREATE INDEX footprint_trips_owner ON footprint_trips(owner_id, start_date);

CREATE TABLE footprint_trip_legs (
  id           TEXT PRIMARY KEY,
  owner_id     TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  trip_id      TEXT REFERENCES footprint_trips(id) ON DELETE SET NULL,
  mode         TEXT NOT NULL CHECK (mode IN ('flight','train','hotel')),
  code         TEXT NOT NULL DEFAULT '',
  from_city_id TEXT,
  to_city_id   TEXT NOT NULL,
  from_label   TEXT NOT NULL DEFAULT '',
  to_label     TEXT NOT NULL DEFAULT '',
  depart_at    INTEGER NOT NULL,
  arrive_at    INTEGER,
  status       TEXT NOT NULL DEFAULT 'booked' CHECK (status IN ('booked','cancelled')),
  source_key   TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  UNIQUE (owner_id, source_key)
);

CREATE TABLE footprint_celebrations (
  owner_id   TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  key        TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('city','province','country','milestone')),
  label      TEXT NOT NULL,
  detail     TEXT NOT NULL DEFAULT '',
  city_id    TEXT,
  created_at INTEGER NOT NULL,
  acked_at   INTEGER,
  PRIMARY KEY (owner_id, key)
);

CREATE TABLE health_hourly (
  owner_id   TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  day        TEXT NOT NULL,
  hour       INTEGER NOT NULL CHECK (hour BETWEEN 0 AND 23),
  source     TEXT NOT NULL CHECK (source IN ('manual','apple_health')),
  steps      INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (owner_id, day, hour, source)
);

ALTER TABLE health_daily ADD COLUMN distance_m INTEGER;
ALTER TABLE health_daily ADD COLUMN floors INTEGER;
`,
};

/** v3: the phone's activity type per point, and cached place lookups (高德逆地理编码). */
export const footprintsV3Migration = {
  id: 'footprints_v3_activity_geocode',
  sql: `
ALTER TABLE footprint_points ADD COLUMN activity TEXT CHECK (activity IN ('walk','run','cycle','drive','still'));

CREATE TABLE footprint_geocode (
  owner_id   TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  cell       TEXT NOT NULL,
  name       TEXT NOT NULL,
  category   TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (owner_id, cell)
);
`,
};
