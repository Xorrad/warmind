<?php

/** JSON requests and responses. */

declare(strict_types=1);

/** Send a JSON answer (or none for 204) and stop. */
function json_response(int $status, mixed $body = null, array $headers = []): never
{
    http_response_code($status);
    foreach ($headers as $name => $value) header("$name: $value");
    if ($status !== 204) {
        header('Content-Type: application/json; charset=utf-8');
        echo json_encode($body, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_PRESERVE_ZERO_FRACTION);
    }
    exit;
}

/**
 * The request's JSON body: arrays, or objects (stdClass) when !$assoc.
 * Only JSON is accepted: browsers cannot send it across sites without a CORS preflight, which is never allowed,
 * so no cross-site form can post here (no CSRF).
 * @param int $maxBytes Larger bodies get a 413.
 */
function json_body(int $maxBytes = 20 * 1024, bool $assoc = true): array|stdClass
{
    $type = strtolower(trim(explode(';', $_SERVER['CONTENT_TYPE'] ?? '')[0]));
    if ($type !== 'application/json') json_response(415, ['error' => 'JSON expected.']);
    $length = (int) ($_SERVER['CONTENT_LENGTH'] ?? 0);
    if ($length > $maxBytes) json_response(413, ['error' => 'Request too large.']);
    $raw = file_get_contents('php://input', false, null, 0, $maxBytes + 1);
    if (strlen($raw) > $maxBytes) json_response(413, ['error' => 'Request too large.']);
    if ($raw === '') return $assoc ? [] : new stdClass();
    try {
        $body = json_decode($raw, $assoc, 128, JSON_THROW_ON_ERROR);
    } catch (JsonException) {
        json_response(400, ['error' => 'Malformed JSON.']);
    }
    if ($assoc) return is_array($body) ? $body : [];
    return $body instanceof stdClass ? $body : new stdClass();
}

/** The client's IP (the host's proxy passes the real one in REMOTE_ADDR). */
function client_ip(): string
{
    return $_SERVER['REMOTE_ADDR'] ?? 'unknown';
}
