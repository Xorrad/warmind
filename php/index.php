<?php

/**
 * WarMind API (front controller): every /api/... request comes here (see
 * web/.htaccess, or php/dev-router.php with PHP's built-in server).
 *
 *   GET  /api/build             version, commit, test sessions allowed
 *   GET  /api/health            the API and the database answer
 *   GET  /api/auth/challenge    anti-bot challenge to solve before registering
 *   POST /api/auth/register     { username, password, challenge, nonce, remember, website }
 *   POST /api/auth/login        { username, password, remember, website }
 *   POST /api/auth/logout
 *   GET  /api/auth/me           the logged-in user, or 401
 *   POST /api/auth/delete       { password }: delete the account for good
 *   GET  /api/save              { data, version, updatedAt }
 *   POST /api/save              { data, version } -> { version, updatedAt }
 *   POST /api/save/reset        forget the saved game (a new game)
 *
 * JSON in, JSON out, never cached. GET and POST only: the host's firewall
 * drops PUT, PATCH and DELETE.
 */

declare(strict_types=1);

require __DIR__ . '/lib/config.php';
require __DIR__ . '/lib/http.php';
require __DIR__ . '/lib/db.php';
require __DIR__ . '/lib/antibot.php';
require __DIR__ . '/lib/auth.php';
require __DIR__ . '/lib/save.php';

set_exception_handler(function (Throwable $e): void {
    error_log('WarMind: ' . $e);
    if (!headers_sent()) json_response(500, ['error' => 'Server error.']);
});

header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

$config = load_config();
$path = preg_replace('#^/api#', '', parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/');
$path = rtrim($path, '/') ?: '/';
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

// Routes that need no database
if ($path === '/build' && $method === 'GET') {
    json_response(200, build_info() + ['testSessions' => $config['testSessions']]);
}

try {
    $db = open_db($config['dbPath']);
} catch (Throwable $e) {
    error_log('WarMind: cannot open the database: ' . $e->getMessage());
    json_response(503, $path === '/health' ? ['ok' => false] : ['error' => 'The service is unavailable.']);
}

if ($path === '/health' && $method === 'GET') {
    $db->query('SELECT 1')->fetchColumn();
    $build = build_info();
    json_response(200, ['ok' => true, 'version' => $build['version'], 'commit' => $build['commit']]);
}

$routes = [
    'GET /auth/challenge' => fn() => auth_challenge($db, $config),
    'POST /auth/register' => fn() => auth_register($db, $config),
    'POST /auth/login' => fn() => auth_login($db, $config),
    'POST /auth/logout' => fn() => auth_logout($db, $config),
    'GET /auth/me' => fn() => auth_me($db, $config),
    'POST /auth/delete' => fn() => auth_delete($db, $config),
    'POST /save/reset' => fn() => save_reset($db, $config),
    'GET /save' => fn() => save_load($db, $config),
    'POST /save' => fn() => save_store($db, $config),
];

$route = $routes["$method $path"] ?? null;
if ($route === null) json_response(404, ['error' => 'Not found.']);
$route();
