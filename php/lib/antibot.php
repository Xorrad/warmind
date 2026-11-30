<?php

/**
 * Anti-bot measures, all self-hosted (no third-party captcha):
 *
 *  - rate limits per client IP (fixed windows, in the database);
 *  - lockout of an account after repeated failed logins;
 *  - honeypot: a form field hidden from people, that bots fill in;
 *  - signed challenges for registration: the server hands out a random
 *    salt signed with HMAC; the browser must find a nonce such that
 *    SHA-256(salt:nonce) starts with `bits` zero bits (proof of work, about
 *    a second in a browser), the challenge must be at least `minAgeMs` old
 *    (scripted instant submissions fail) and at most `maxAgeMs`, and it can
 *    be used once only.
 */

declare(strict_types=1);

/**
 * Count a hit on a fixed-window limit.
 * @return int Seconds to wait when over the limit, else 0.
 */
function rate_limit_hit(PDO $db, string $key, array $limit): int
{
    $now = now_ms();
    return db_transaction($db, function () use ($db, $key, $limit, $now) {
        $row = db_row($db, 'SELECT count, reset FROM throttle WHERE key = ?', [$key]);
        if (!$row || $row['reset'] <= $now) {
            $row = ['count' => 0, 'reset' => $now + $limit['windowMs']];
        }
        $row['count']++;
        db_run($db, 'INSERT INTO throttle (key, count, reset) VALUES (?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET count = excluded.count, reset = excluded.reset', [$key, $row['count'], $row['reset']]);
        return $row['count'] > $limit['max'] ? (int) ceil(($row['reset'] - $now) / 1000) : 0;
    });
}

/** Answer 429 if this IP is over the route's limit. */
function rate_limit(PDO $db, array $config, string $name): void
{
    $wait = rate_limit_hit($db, "$name:" . client_ip(), $config['limits'][$name]);
    if ($wait > 0) {
        json_response(429, ['error' => 'Too many attempts. Try again in ' . ceil($wait / 60) . ' min.'], ['Retry-After' => (string) $wait]);
    }
}

/** Seconds left on an account's lock, or 0. */
function lockout_left(PDO $db, string $user): int
{
    $row = db_row($db, 'SELECT locked_until FROM throttle WHERE key = ?', ["lock:$user"]);
    $left = ($row['locked_until'] ?? 0) - now_ms();
    return $left > 0 ? (int) ceil($left / 1000) : 0;
}

/** A failed login: after maxFailures within windowMs, lock for lockMs. */
function lockout_fail(PDO $db, array $config, string $user): void
{
    ['maxFailures' => $max, 'windowMs' => $window, 'lockMs' => $lock] = $config['lockout'];
    $now = now_ms();
    db_transaction($db, function () use ($db, $user, $max, $window, $lock, $now) {
        $row = db_row($db, 'SELECT count, reset FROM throttle WHERE key = ?', ["lock:$user"]);
        if (!$row || $row['reset'] <= $now) $row = ['count' => 0, 'reset' => $now + $window];
        $row['count']++;
        $until = $row['count'] >= $max ? $now + $lock : 0;
        db_run($db, 'INSERT INTO throttle (key, count, reset, locked_until) VALUES (?, ?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET count = excluded.count, reset = excluded.reset, locked_until = excluded.locked_until',
            ["lock:$user", $row['count'], $row['reset'], $until]);
    });
}

function lockout_succeed(PDO $db, string $user): void
{
    db_run($db, 'DELETE FROM throttle WHERE key = ?', ["lock:$user"]);
}

/** Whether the honeypot field was filled in (a bot). */
function honeypot_tripped(array $body): bool
{
    return is_string($body['website'] ?? null) && trim($body['website']) !== '';
}

/** Number of leading zero bits of a binary string. */
function leading_zero_bits(string $bytes): int
{
    $bits = 0;
    foreach (str_split($bytes) as $char) {
        $byte = ord($char);
        if ($byte === 0) {
            $bits += 8;
            continue;
        }
        for ($mask = 0x80; ($byte & $mask) === 0; $mask >>= 1) $bits++;
        return $bits;
    }
    return $bits;
}

function challenge_signature(array $c, string $secret): string
{
    return hash_hmac('sha256', "{$c['id']}|{$c['salt']}|{$c['bits']}|{$c['issued']}", $secret);
}

function challenge_issue(array $config): array
{
    $c = [
        'id' => bin2hex(random_bytes(16)),
        'salt' => bin2hex(random_bytes(16)),
        'bits' => $config['pow']['bits'],
        'issued' => now_ms(),
    ];
    return $c + ['sig' => challenge_signature($c, $config['secret'])];
}

/**
 * @return string|null Why the challenge is refused, or null when valid
 * (it is then marked as used).
 */
function challenge_verify(PDO $db, array $config, mixed $challenge, mixed $nonce): ?string
{
    if (!is_array($challenge)) return 'missing challenge';
    $c = [
        'id' => (string) ($challenge['id'] ?? ''),
        'salt' => (string) ($challenge['salt'] ?? ''),
        'bits' => (int) ($challenge['bits'] ?? 0),
        'issued' => (int) ($challenge['issued'] ?? 0),
    ];
    $sig = $challenge['sig'] ?? null;
    if (!is_string($sig) || !hash_equals(challenge_signature($c, $config['secret']), $sig)) return 'bad signature';
    if ($c['bits'] < $config['pow']['bits']) return 'too easy';
    $age = now_ms() - $c['issued'];
    if ($age < $config['pow']['minAgeMs']) return 'too fast';
    if ($age > $config['pow']['maxAgeMs']) return 'expired';
    if (!is_int($nonce) || $nonce < 0) return 'bad nonce';
    if (leading_zero_bits(hash('sha256', "{$c['salt']}:$nonce", true)) < $c['bits']) return 'wrong solution';
    $fresh = db_run($db, 'INSERT OR IGNORE INTO used_challenges (id, expires) VALUES (?, ?)', [
        $c['id'],
        $c['issued'] + $config['pow']['maxAgeMs'],
    ]);
    return $fresh === 1 ? null : 'already used';
}
