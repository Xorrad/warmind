<?php

/**
 * Settings: the app's .env file, then the environment (which wins).
 *
 * The .env sits next to the website folder: <site>/../.env, i.e.
 * ~/warmind/.env for ~/warmind/public, or the repository's .env for dist/.
 * WARMIND_ENV can point elsewhere.
 *
 *   DB_PATH         SQLite file (relative paths: from the .env's folder)
 *   SESSION_SECRET  long random string (signs the anti-bot challenges)
 *   APP_ENV         production: secure cookies, no test sessions
 *   TEST_SESSIONS   1: allow test sessions (?session=demo) in production
 *
 * Tests (WARMIND_TEST=1) may also set BCRYPT_ROUNDS, POW_BITS,
 * POW_MIN_AGE_MS and send the server's time in an X-Test-Now header.
 */

declare(strict_types=1);

/** Read a KEY=value file (# comments, optional quotes). */
function read_env_file(string $file): array
{
    $values = [];
    if (!is_readable($file)) return $values;
    foreach (file($file, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) as $line) {
        $line = trim($line);
        if ($line === '' || $line[0] === '#' || !str_contains($line, '=')) continue;
        [$key, $value] = array_map('trim', explode('=', $line, 2));
        if (preg_match('/^(["\'])(.*)\1$/', $value, $m)) $value = $m[2];
        $values[$key] = $value;
    }
    return $values;
}

function load_config(): array
{
    static $config = null;
    if ($config !== null) return $config;

    $envFile = getenv('WARMIND_ENV') ?: dirname(__DIR__, 3) . '/.env';
    $file = read_env_file($envFile);
    $get = function (string $key, ?string $default = null) use ($file): ?string {
        $value = getenv($key);
        return $value !== false ? $value : ($file[$key] ?? $default);
    };

    // APP_ENV; NODE_ENV is still read from .env files of the Node.js version
    $production = ($get('APP_ENV') ?? $get('NODE_ENV')) === 'production';
    $test = $get('WARMIND_TEST') === '1' && !$production;

    $secret = $get('SESSION_SECRET') ?? '';
    if ($secret === '') {
        if ($production) throw new RuntimeException('SESSION_SECRET is required in production.');
        $secret = 'development-only-secret';
    }

    $dbPath = $get('DB_PATH', 'data/warmind.db');
    // Absolute: /…, or on Windows C:\… or \\server\…
    $absolute = preg_match('#^([A-Za-z]:)?[\\\\/]#', $dbPath) === 1;
    if (!$absolute && $dbPath !== ':memory:') $dbPath = dirname($envFile) . '/' . $dbPath;

    $int = fn(string $key, int $default) => $test && $get($key) !== null ? (int) $get($key) : $default;
    $config = [
        'production' => $production,
        'test' => $test,
        'secret' => $secret,
        'dbPath' => $dbPath,
        'testSessions' => !$production || $get('TEST_SESSIONS') === '1',
        // (not "warmind_sid": PHP reads the Node.js version's "warmind.sid"
        // cookie under that name, which would hide the new one)
        'cookieName' => 'warmind_session',
        'legacyCookies' => ['warmind.sid'],
        // "Remember me": 30 days from the last visit; otherwise the cookie
        // ends with the browser, and the session a day after the last visit
        'sessionDays' => 30,
        'shortSessionHours' => 24,
        'bcryptRounds' => $int('BCRYPT_ROUNDS', 12),
        'pow' => ['bits' => $int('POW_BITS', 18), 'minAgeMs' => $int('POW_MIN_AGE_MS', 2000), 'maxAgeMs' => 10 * 60 * 1000],
        'limits' => [
            'login' => ['windowMs' => 15 * 60 * 1000, 'max' => $int('LIMIT_LOGIN', 20)],
            'register' => ['windowMs' => 60 * 60 * 1000, 'max' => $int('LIMIT_REGISTER', 5)],
            'challenge' => ['windowMs' => 15 * 60 * 1000, 'max' => $int('LIMIT_CHALLENGE', 60)],
        ],
        'lockout' => ['maxFailures' => 5, 'windowMs' => 15 * 60 * 1000, 'lockMs' => 15 * 60 * 1000],
    ];
    return $config;
}

/** The current time in ms; tests can move it (X-Test-Now: ISO date). */
function now_ms(): int
{
    $config = load_config();
    if ($config['test'] && isset($_SERVER['HTTP_X_TEST_NOW'])) {
        $t = strtotime($_SERVER['HTTP_X_TEST_NOW']);
        if ($t !== false) return $t * 1000;
    }
    return (int) floor(microtime(true) * 1000);
}

/** Short hash of the commit checked out (development: no build.json), or null. */
function checkout_commit(): ?string
{
    $git = dirname(__DIR__, 2) . '/.git';
    $head = trim((string) @file_get_contents("$git/HEAD"));
    if (!str_starts_with($head, 'ref: ')) return preg_match('/^[0-9a-f]{7,}$/', $head) ? substr($head, 0, 7) : null;
    $ref = substr($head, 5);
    $hash = trim((string) @file_get_contents("$git/$ref"));
    // (or among the packed refs)
    if ($hash === '' && preg_match('/^([0-9a-f]{40}) ' . preg_quote($ref, '/') . '$/m', (string) @file_get_contents("$git/packed-refs"), $m)) {
        $hash = $m[1];
    }
    return preg_match('/^[0-9a-f]{7,}$/', $hash) ? substr($hash, 0, 7) : null;
}

/** Version and commit, written to build.json by scripts/build-site.js. */
function build_info(): array
{
    $info = json_decode((string) @file_get_contents(__DIR__ . '/../build.json'), true);
    // Not built (development): the repository's version and commit
    $info ??= [
        'version' => json_decode((string) @file_get_contents(dirname(__DIR__, 2) . '/package.json'), true)['version'] ?? null,
        'commit' => checkout_commit(),
    ];
    $config = load_config();
    return [
        'version' => $info['version'] ?? '0.0.0',
        'commit' => $info['commit'] ?? null,
        'env' => $config['production'] ? 'production' : 'development',
        'builtAt' => $info['builtAt'] ?? null,
    ];
}
