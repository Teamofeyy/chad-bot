#!/usr/bin/env bash
set -euo pipefail

target=${1:?Usage: bash deploy/import-materials.sh user@host [ssh options]}
shift
deploy_dir=$(cd -- "$(dirname -- "$0")" && pwd)
materials="$deploy_dir/../materials"
test -d "$materials"

paths=$(mktemp)
trap 'rm -f -- "$paths"' EXIT
while IFS=$'\t' read -r subject topic filename download_name || [[ -n "$filename" ]]; do
    case "$filename" in
        ''|/*|..|../*|*/../*|*/..) continue ;;
    esac
    if [[ -f "$materials/$filename" && ! -L "$materials/$filename" ]]; then
        printf '%s\0' "$filename"
    fi
done < "$deploy_dir/catalog.tsv" > "$paths"

tar -cf - -C "$deploy_dir" catalog.tsv -C "$materials" --null -T "$paths" |
    ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes -o ServerAliveInterval=15 "$@" -- "$target" '
        set -eu
        export PATH="/nix/var/nix/profiles/chad-bot/bin:$PATH"
        root="$HOME/chad-bot"
        release=$(readlink -f "$root/current")
        staging=$(mktemp -d "$root/import.XXXXXXXX")
        trap "rm -rf -- \"\$staging\"" EXIT
        mkdir "$staging/files"
        tar --no-same-owner --no-same-permissions -xf - -C "$staging/files"
        chmod -R a+rX "$staging/files"
        docker compose -p chad-bot --env-file "$root/.env" --env-file "$release/image.env" \
          -f "$release/compose.yaml" run --rm --no-deps -T --volume "$staging/files:/imports:ro" \
          app linguistics-mini-app import /imports/catalog.tsv
    '
