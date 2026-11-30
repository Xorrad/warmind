<?php

/**
 * SQLite database (one file, DB_PATH): the same schema as the Node.js
 * version, so its database is used as it is, plus the anti-bot tables
 * (PHP keeps nothing in memory between requests).
 */

declare(strict_types=1);

const SCHEMA = <<<'SQL'
CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY,
    username      TEXT    NOT NULL,
    username_key  TEXT    NOT NULL UNIQUE,  -- lowercase, for case-insensitive uniqueness
    password_hash TEXT    NOT NULL,
    created_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
-- Logins: sid is the SHA-256 of the cookie's token, sess a JSON object
CREATE TABLE IF NOT EXISTS sessions (
    sid     TEXT    PRIMARY KEY,
    sess    TEXT    NOT NULL,
    expires INTEGER NOT NULL                -- ms since epoch
);
CREATE INDEX IF NOT EXISTS sessions_expires ON sessions (expires);
-- One saved game per user: tasks, points ledger and campaign, as JSON.
-- version goes up by one on every save (optimistic concurrency).
CREATE TABLE IF NOT EXISTS saves (
    user_id    INTEGER PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    data       TEXT    NOT NULL,
    version    INTEGER NOT NULL,
    updated_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    news       TEXT    NOT NULL DEFAULT '[]'  -- unused since the browser settles the days
);
-- Rate limits and login lockouts: a counter per key over a time window
CREATE TABLE IF NOT EXISTS throttle (
    key          TEXT    PRIMARY KEY,
    count        INTEGER NOT NULL,
    reset        INTEGER NOT NULL,             -- ms: end of the window
    locked_until INTEGER NOT NULL DEFAULT 0    -- ms
);
-- Registration challenges already used (each works once)
CREATE TABLE IF NOT EXISTS used_challenges (
    id      TEXT    PRIMARY KEY,
    expires INTEGER NOT NULL
);
SQL;

function open_db(string $file): PDO
{
    if ($file !== ':memory:' && !is_dir(dirname($file))) mkdir(dirname($file), 0700, true);
    $db = new PDO("sqlite:$file", null, null, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_TIMEOUT => 5,
    ]);
    $db->exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    $db->exec(SCHEMA);
    // Now and then, forget expired sessions and counters
    if (random_int(1, 100) === 1) {
        $now = now_ms();
        $db->prepare('DELETE FROM sessions WHERE expires < ?')->execute([$now]);
        $db->prepare('DELETE FROM throttle WHERE reset < ? AND locked_until < ?')->execute([$now, $now]);
        $db->prepare('DELETE FROM used_challenges WHERE expires < ?')->execute([$now]);
    }
    return $db;
}

/** Run $fn in a transaction that takes the write lock at once. */
function db_transaction(PDO $db, callable $fn): mixed
{
    $db->exec('BEGIN IMMEDIATE');
    try {
        $result = $fn();
        $db->exec('COMMIT');
        return $result;
    } catch (Throwable $e) {
        $db->exec('ROLLBACK');
        throw $e;
    }
}

/** One row, or null. */
function db_row(PDO $db, string $sql, array $params = []): ?array
{
    $stmt = $db->prepare($sql);
    $stmt->execute($params);
    $row = $stmt->fetch();
    return $row === false ? null : $row;
}

function db_run(PDO $db, string $sql, array $params = []): int
{
    $stmt = $db->prepare($sql);
    $stmt->execute($params);
    return $stmt->rowCount();
}
