#!/usr/bin/env bash
set -euo pipefail

release=$(cd -- "$(dirname -- "$0")/.." && pwd -P)
root=$(dirname -- "$release")
[[ "${root##*/}" == chad-bot-staging ]]
tar -cf - -C "$release/staging" fixtures.tsv \
    -C "$release/staging/fixtures" lecture.pdf exercises.docx slides.pptx exercises.txt |
    docker compose --project-name chad-bot-staging --env-file "$root/.env" \
        --env-file "$release/image.env" -f "$release/staging/compose.yaml" \
        run --rm --no-deps -T app sh -eu -c '
            directory=$(mktemp -d)
            trap "rm -rf -- \"\$directory\"" EXIT
            tar -xf - -C "$directory"
            linguistics-mini-app import "$directory/fixtures.tsv"
            linguistics-mini-app prepare-documents
        '
