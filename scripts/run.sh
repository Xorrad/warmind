#!/usr/bin/env bash
# Run the website locally (Git Bash on Windows): PHP's server in its own
# cmd window, the site in Firefox. Close the cmd window to stop the server.
#   scripts/run.sh         port 3000
#   scripts/run.sh 8080    another port

cd "$(dirname "$0")/.." || exit 1
PORT="${1:-3000}"
URL="http://localhost:$PORT/"

# The server, with its output in a cmd window
cmd.exe //c start "WarMind server - $URL" cmd //k php -S "localhost:$PORT" php/dev-router.php

# The site, once the server is up
sleep 1
cmd.exe //c start firefox "$URL"
