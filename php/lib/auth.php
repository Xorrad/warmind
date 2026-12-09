<?php

/**
 * Register, login, logout, sessions.
 *
 * A session is a random token in an HttpOnly cookie; the database keeps
 * only its SHA-256 (a leaked database does not log anyone in). With
 * "Remember me" (`remember: true`), the cookie and the session last 30
 * days from the last visit; without, the cookie ends when the browser
 * closes and the session a day after the last visit. `website` is the
 * honeypot field: real forms leave it empty.
 */

declare(strict_types=1);

const USERNAME_PATTERN = '/^[A-Za-z0-9_-]{3,24}$/';
const PASSWORD_MIN = 8;
/** bcrypt only uses the first 72 bytes of a password. */
const PASSWORD_MAX_BYTES = 72;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Check the registration fields; returns an error message or null. */
function validate_credentials(mixed $username, mixed $password): ?string
{
    if (!is_string($username) || !preg_match(USERNAME_PATTERN, $username)) return 'Usernames are 3 to 24 letters, digits, "_" or "-".';
    if (!is_string($password) || mb_strlen($password) < PASSWORD_MIN) return 'Passwords need at least ' . PASSWORD_MIN . ' characters.';
    if (strlen($password) > PASSWORD_MAX_BYTES) return 'Passwords are limited to ' . PASSWORD_MAX_BYTES . ' bytes.';
    if (str_contains(mb_strtolower($password), strtolower($username))) return 'The password must not contain the username.';
    return null;
}

function public_user(array $u): array
{
    return ['id' => (int) $u['id'], 'username' => $u['username'], 'createdAt' => $u['createdAt']];
}

function get_user(PDO $db, int $id): ?array
{
    return db_row($db, 'SELECT id, username, created_at AS createdAt FROM users WHERE id = ?', [$id]);
}

/** How long a session lasts after the last visit (ms). */
function session_lifetime(array $config, bool $remember): int
{
    return $remember ? $config['sessionDays'] * DAY_MS : $config['shortSessionHours'] * 3600 * 1000;
}

/**
 * Set the session cookie: until $expiresMs, or until the browser closes
 * when null; an empty value with 1 deletes it.
 */
function set_session_cookie(array $config, string $value, ?int $expiresMs, ?string $name = null): void
{
    setcookie($name ?? $config['cookieName'], $value, [
        'expires' => $expiresMs === null ? 0 : intdiv($expiresMs, 1000),
        'path' => '/',
        'secure' => $config['production'],
        'httponly' => true,
        'samesite' => 'Lax',
    ]);
}

/** Delete the cookies of the Node.js version, if the browser still has them. */
function clear_legacy_cookies(array $config): void
{
    foreach ($config['legacyCookies'] as $name) {
        if (str_contains($_SERVER['HTTP_COOKIE'] ?? '', "$name=")) set_session_cookie($config, '', 1, $name);
    }
}

/** Log a user in: a new session (and token) each time, so no fixation. */
function start_session(PDO $db, array $config, int $userId, bool $remember): void
{
    $token = bin2hex(random_bytes(32));
    $expires = now_ms() + session_lifetime($config, $remember);
    db_run($db, 'INSERT INTO sessions (sid, sess, expires) VALUES (?, ?, ?)', [
        hash('sha256', $token),
        json_encode(['userId' => $userId, 'remember' => $remember]),
        $expires,
    ]);
    set_session_cookie($config, $token, $remember ? $expires : null);
    clear_legacy_cookies($config);
}

/**
 * The logged-in user, or null. Each visit extends the session (in the
 * database at most every 1/30 of its lifetime: a day for 30 days).
 */
function current_user(PDO $db, array $config): ?array
{
    $token = $_COOKIE[$config['cookieName']] ?? null;
    if (!is_string($token) || !preg_match('/^[0-9a-f]{64}$/', $token)) return null;
    $sid = hash('sha256', $token);
    $row = db_row($db, 'SELECT sess, expires FROM sessions WHERE sid = ?', [$sid]);
    $now = now_ms();
    if (!$row || $row['expires'] < $now) return null;
    $sess = json_decode($row['sess'], true);
    $userId = $sess['userId'] ?? null;
    $user = is_int($userId) ? get_user($db, $userId) : null;
    if (!$user) return null;
    $remember = $sess['remember'] ?? true;
    $lifetime = session_lifetime($config, $remember);
    $expires = $now + $lifetime;
    if ($expires - $row['expires'] > $lifetime / 30) {
        db_run($db, 'UPDATE sessions SET expires = ? WHERE sid = ?', [$expires, $sid]);
        if ($remember) set_session_cookie($config, $token, $expires);
    }
    return $user;
}

/** The logged-in user, or a 401. */
function require_user(PDO $db, array $config): array
{
    return current_user($db, $config) ?? json_response(401, ['error' => 'Not logged in.']);
}

function auth_challenge(PDO $db, array $config): never
{
    rate_limit($db, $config, 'challenge');
    json_response(200, challenge_issue($config));
}

function auth_register(PDO $db, array $config): never
{
    rate_limit($db, $config, 'register');
    $body = json_body();
    $botError = fn() => json_response(400, ['error' => 'Verification failed. Reload the page and try again.']);
    if (honeypot_tripped($body)) $botError();
    if (challenge_verify($db, $config, $body['challenge'] ?? null, $body['nonce'] ?? null) !== null) $botError();
    $username = $body['username'] ?? null;
    $password = $body['password'] ?? null;
    $invalid = validate_credentials($username, $password);
    if ($invalid) json_response(400, ['error' => $invalid]);
    $hash = password_hash($password, PASSWORD_BCRYPT, ['cost' => $config['bcryptRounds']]);
    try {
        db_run($db, 'INSERT INTO users (username, username_key, password_hash) VALUES (?, ?, ?)', [$username, strtolower($username), $hash]);
    } catch (PDOException $e) {
        if (str_contains($e->getMessage(), 'UNIQUE')) json_response(409, ['error' => 'This username is taken.']);
        throw $e;
    }
    $user = get_user($db, (int) $db->lastInsertId());
    start_session($db, $config, (int) $user['id'], ($body['remember'] ?? true) === true);
    json_response(201, ['user' => public_user($user)]);
}

function auth_login(PDO $db, array $config): never
{
    rate_limit($db, $config, 'login');
    $body = json_body();
    $failed = fn() => json_response(401, ['error' => 'Wrong username or password.']);
    $username = $body['username'] ?? null;
    $password = $body['password'] ?? null;
    if (honeypot_tripped($body)) $failed();
    if (!is_string($username) || !is_string($password) || strlen($username) > 64 || strlen($password) > 256) $failed();
    $key = strtolower($username);
    $locked = lockout_left($db, $key);
    if ($locked > 0) {
        json_response(429, ['error' => 'Too many failed attempts on this account. Try again in ' . ceil($locked / 60) . ' min.'], [
            'Retry-After' => (string) $locked,
        ]);
    }
    $user = db_row($db, 'SELECT id, username, password_hash AS passwordHash, created_at AS createdAt FROM users WHERE username_key = ?', [$key]);
    // Unknown users are checked against a dummy hash, so both take as long
    $hash = $user['passwordHash'] ?? '$2y$12$BubdYWycINdjcpu3IACZhOFjrDcpN4IOdXn.85USPn.ZcBFSU2IY2';
    $ok = password_verify($password, $hash);
    if (!$user || !$ok) {
        lockout_fail($db, $config, $key);
        $failed();
    }
    lockout_succeed($db, $key);
    // Hashes made with other settings (or by the Node.js version) are redone
    if (password_needs_rehash($hash, PASSWORD_BCRYPT, ['cost' => $config['bcryptRounds']])) {
        db_run($db, 'UPDATE users SET password_hash = ? WHERE id = ?', [
            password_hash($password, PASSWORD_BCRYPT, ['cost' => $config['bcryptRounds']]),
            $user['id'],
        ]);
    }
    start_session($db, $config, (int) $user['id'], ($body['remember'] ?? false) === true);
    json_response(200, ['user' => public_user($user)]);
}

function auth_logout(PDO $db, array $config): never
{
    $token = $_COOKIE[$config['cookieName']] ?? null;
    if (is_string($token)) db_run($db, 'DELETE FROM sessions WHERE sid = ?', [hash('sha256', $token)]);
    set_session_cookie($config, '', 1);
    clear_legacy_cookies($config);
    json_response(204);
}

/**
 * Delete the logged-in user's account for good: the user, their saved game
 * (ON DELETE CASCADE) and every session of theirs. The password is asked
 * again (a computer left logged in must not lose an account in one click).
 */
function auth_delete(PDO $db, array $config): never
{
    rate_limit($db, $config, 'login');
    $user = require_user($db, $config);
    $password = json_body()['password'] ?? null;
    $hash = db_row($db, 'SELECT password_hash AS hash FROM users WHERE id = ?', [$user['id']])['hash'] ?? '';
    if (!is_string($password) || strlen($password) > 256 || !password_verify($password, $hash)) {
        json_response(403, ['error' => 'Wrong password.']);
    }
    db_transaction($db, function () use ($db, $user) {
        db_run($db, "DELETE FROM sessions WHERE json_extract(sess, '$.userId') = ?", [(int) $user['id']]);
        db_run($db, 'DELETE FROM saves WHERE user_id = ?', [(int) $user['id']]);
        db_run($db, 'DELETE FROM users WHERE id = ?', [(int) $user['id']]);
    });
    set_session_cookie($config, '', 1);
    json_response(204);
}

function auth_me(PDO $db, array $config): never
{
    json_response(200, ['user' => public_user(require_user($db, $config))]);
}
