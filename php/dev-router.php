<?php

/**
 * Router for PHP's built-in server, for development and tests: serves the
 * repository as it is, laid out like the built site (scripts/build-site.js)
 * and with the same rules as web/htaccess.
 *
 *   php -S localhost:3000 php/dev-router.php      (npm run dev)
 */

declare(strict_types=1);

$repo = dirname(__DIR__);
if (getenv('WARMIND_ENV') === false) putenv("WARMIND_ENV=$repo/.env");

$uri = $_SERVER['REQUEST_URI'] ?? '/';
$path = rawurldecode(parse_url($uri, PHP_URL_PATH) ?: '/');
$query = parse_url($uri, PHP_URL_QUERY);
$query = $query ? "?$query" : '';

if ($path === '/api' || str_starts_with($path, '/api/')) {
    require "$repo/php/index.php";
    return true;
}

header('X-Content-Type-Options: nosniff');

// Clean page URLs: client/login.html is served at /login/
if ($path === '/index.html') {
    header("Location: /$query", true, 301);
    return true;
}
if (preg_match('#^/([\w-]+)(\.html|/)?$#', $path, $m) && $m[1] !== 'index' && is_file("$repo/client/{$m[1]}.html")) {
    if (($m[2] ?? '') !== '/') {
        header("Location: /{$m[1]}/$query", true, 301);
        return true;
    }
    $path = "/{$m[1]}.html";
}
if ($path === '/') $path = '/index.html';

// Folders of the built site
$mounts = [
    '/engine/' => "$repo/engine/",
    '/vendor/d3-delaunay/' => "$repo/node_modules/d3-delaunay/dist/",
    '/' => "$repo/client/",
];
foreach ($mounts as $prefix => $dir) {
    if (!str_starts_with($path, $prefix)) continue;
    $file = realpath($dir . substr($path, strlen($prefix)));
    if ($file === false || !is_file($file) || !str_starts_with($file, realpath($dir))) break;
    $types = [
        'html' => 'text/html; charset=utf-8',
        'js' => 'text/javascript; charset=utf-8',
        'mjs' => 'text/javascript; charset=utf-8',
        'css' => 'text/css; charset=utf-8',
        'json' => 'application/json',
        'svg' => 'image/svg+xml',
        'png' => 'image/png',
        'jpg' => 'image/jpeg',
        'webp' => 'image/webp',
        'woff2' => 'font/woff2',
        'mp3' => 'audio/mpeg',
        'ogg' => 'audio/ogg',
        'wav' => 'audio/wav',
    ];
    header('Content-Type: ' . ($types[strtolower(pathinfo($file, PATHINFO_EXTENSION))] ?? 'application/octet-stream'));
    header('Cache-Control: no-cache');
    readfile($file);
    return true;
}

http_response_code(404);
header('Content-Type: text/plain');
echo 'Not found';
return true;
