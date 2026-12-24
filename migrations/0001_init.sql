CREATE TABLE plants (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,             -- what the owner calls it; starts as the common name
  species      TEXT NOT NULL DEFAULT '',  -- common name of the type. Empty: not identified yet.
  latin        TEXT NOT NULL DEFAULT '',
  confidence   TEXT NOT NULL DEFAULT '',  -- high, medium or low; empty when the owner picked the type
  alternatives TEXT NOT NULL DEFAULT '[]', -- JSON: other types it could be
  care         TEXT NOT NULL DEFAULT '{}', -- JSON: water, light, humidity, soil, feeding, tip
  water_days   INTEGER,                   -- days between waterings. NULL: not known yet.
  watered_at   TEXT,                      -- NULL: never recorded
  notes        TEXT NOT NULL DEFAULT '',
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Every photo of a plant, with what the model saw in it.
CREATE TABLE checks (
  id         TEXT PRIMARY KEY,
  plant_id   TEXT NOT NULL REFERENCES plants(id) ON DELETE CASCADE,
  photo      TEXT NOT NULL,               -- R2 object key
  result     TEXT,                        -- JSON, see cleanHealth in src/vision.js. NULL: not read yet.
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX checks_plant ON checks(plant_id, created_at);
