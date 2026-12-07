#!/usr/bin/env bash
set -euo pipefail

release=$(cd -- "$(dirname -- "$0")" && pwd -P)
root=$(dirname -- "$release")
exec 9>"$root/deploy.lock"
flock -n 9

if [[ ! -e "$root/.env" ]]; then
    postgres_password=$(od -An -v -N24 -tx1 /dev/urandom | tr -d '[:space:]')
    rustfs_access_key=$(od -An -v -N10 -tx1 /dev/urandom | tr -d '[:space:]')
    rustfs_secret_key=$(od -An -v -N20 -tx1 /dev/urandom | tr -d '[:space:]')
    env_file=$(mktemp "$root/.env.XXXXXXXX")
    trap 'rm -f -- "$env_file"' EXIT
    printf 'POSTGRES_PASSWORD=%s\nRUSTFS_ACCESS_KEY=%s\nRUSTFS_SECRET_KEY=%s\n' \
        "$postgres_password" "$rustfs_access_key" "$rustfs_secret_key" > "$env_file"
    mv -T -- "$env_file" "$root/.env"
fi

compose() {
    local directory=$1
    shift
    local -a config=(-f "$directory/compose.yaml")
    if [[ -f "$root/staging/site.caddy" && -f "$directory/compose.edge.yaml" ]]; then
        export CHAD_STAGING_CADDY_DIR="$root/staging"
        config+=(-f "$directory/compose.edge.yaml")
    fi
    docker compose --project-name chad-bot --env-file "$root/.env" \
        --env-file "$directory/image.env" "${config[@]}" "$@"
}

previous=$(readlink "$root/current" || true)
compose "$release" config --quiet
compose "$release" pull app

if compose "$release" up --detach --pull missing --wait --wait-timeout 120 &&
    public_url=$(compose "$release" exec -T app printenv PUBLIC_URL) &&
    health=$(curl --fail --silent --show-error --retry 12 --retry-all-errors --retry-delay 5 \
        --connect-timeout 5 --max-time 10 --noproxy '*' \
        --connect-to '::127.0.0.1:' "${public_url%/}/health") &&
    [[ "$health" == ok ]]; then
    ln -s "$release" "$release/current"
    mv -Tf "$release/current" "$root/current"
    exit 0
fi

echo 'Deployment health check failed.' >&2
if [[ -n "$previous" ]]; then
    echo 'Restoring the previous release.' >&2
    compose "$previous" up --detach --pull never --wait --wait-timeout 120
fi
exit 1
