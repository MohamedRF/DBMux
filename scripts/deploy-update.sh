#!/usr/bin/env bash
# Pull the latest published DBMux image and recreate the service.
#
#   ./scripts/deploy-update.sh           # docker: down -> pull -> up
#   ./scripts/deploy-update.sh --code    # also `git pull --ff-only` first
#
# The database volume (dbmux_data) and secrets are not touched.
set -euo pipefail

cd "$(dirname "$0")/.."

if [[ "${1:-}" == "--code" ]]; then
  git pull --ff-only
fi

docker compose down
docker compose pull
docker compose up -d
docker compose ps
echo "DBMux updated. Follow logs with: docker compose logs -f dbmux"
