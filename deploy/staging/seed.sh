#!/usr/bin/env bash
set -euo pipefail

release=$(cd -- "$(dirname -- "$0")/.." && pwd -P)
root=$(dirname -- "$release")
[[ "${root##*/}" == chad-bot-staging ]]
docker compose --project-name chad-bot-staging --env-file "$root/.env" \
    --env-file "$release/image.env" -f "$release/staging/compose.yaml" \
    run --rm --no-deps -T app sh -eu -c '
        directory=$(mktemp -d)
        trap "rm -rf -- \"\$directory\"" EXIT
        cp /app/web/out/demo/lecture.pdf /app/web/out/demo/exercises.docx \
            /app/web/out/demo/slides.pptx /app/web/out/demo/exercises.txt "$directory/"
        cat > "$directory/catalog.tsv"
        linguistics-mini-app import "$directory/catalog.tsv"
        linguistics-mini-app prepare-documents
    ' < "$release/staging/fixtures.tsv"
