CREATE TABLE IF NOT EXISTS control (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    enabled INTEGER NOT NULL,
    generation INTEGER NOT NULL
);
INSERT OR IGNORE INTO control VALUES (1, 0, 0);

CREATE TABLE IF NOT EXISTS cancelled (
    clinic TEXT PRIMARY KEY
);

CREATE TABLE IF NOT EXISTS appointments (
    clinic TEXT NOT NULL,
    serial INTEGER NOT NULL CHECK (serial BETWEEN 1 AND 60),
    phone TEXT NOT NULL,
    name TEXT NOT NULL,
    name_key TEXT NOT NULL,
    age INTEGER NOT NULL,
    address TEXT NOT NULL,
    PRIMARY KEY (clinic, serial),
    UNIQUE (clinic, phone, name_key, age)
);

CREATE TABLE IF NOT EXISTS calls (
    id TEXT PRIMARY KEY,
    clinic TEXT NOT NULL,
    phone TEXT NOT NULL,
    generation INTEGER NOT NULL,
    stage TEXT NOT NULL,
    name TEXT,
    age INTEGER,
    address TEXT,
    serial INTEGER,
    ended INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS calls_caller ON calls (clinic, phone);

CREATE TABLE IF NOT EXISTS tts_cache (
    cache_key TEXT PRIMARY KEY,
    audio BLOB NOT NULL
);
