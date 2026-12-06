#!/usr/bin/env bash
set -euo pipefail
umask 077

release=$(cd -- "$(dirname -- "$0")/.." && pwd -P)
root=$(dirname -- "$release")
production="$(dirname -- "$root")/chad-bot/current/image.env"
[[ "${root##*/}" == chad-bot-staging && -s "$production" ]] || {
    echo 'Expected a separate staging release and an installed production stack.' >&2
    exit 1
}
exec 9>"$root/deploy.lock"
flock -n 9
unset APP_IMAGE PUBLIC_URL TELEGRAM_BOT_TOKEN TELEGRAM_BOT_USERNAME TELEGRAM_ADMIN_ID
unset POSTGRES_PASSWORD RUSTFS_ACCESS_KEY RUSTFS_SECRET_KEY

value() {
    sed -n "s/^$1=//p" "$2"
}
stage_url=$(value PUBLIC_URL "$release/image.env")
stage_token=$(value TELEGRAM_BOT_TOKEN "$release/image.env")
stage_user=$(value TELEGRAM_BOT_USERNAME "$release/image.env")
prod_url=$(value PUBLIC_URL "$production")
prod_token=$(value TELEGRAM_BOT_TOKEN "$production")
prod_user=$(value TELEGRAM_BOT_USERNAME "$production")
if [[ ! "$stage_url" =~ ^https://[a-zA-Z0-9][a-zA-Z0-9.-]*\.[a-zA-Z0-9-]+$ ||
      ! "$stage_token" =~ ^[0-9]+:[a-zA-Z0-9_-]+$ ||
      ! "$stage_user" =~ ^[a-zA-Z0-9_]+$ ||
      -z "$prod_url" || -z "$prod_token" || -z "$prod_user" ||
      "${stage_url,,}" == "${prod_url,,}" ||
      "${stage_user,,}" == "${prod_user,,}" ||
      "${stage_token%%:*}" == "${prod_token%%:*}" ]]; then
    echo 'Staging requires a different HTTPS hostname and a different BotFather bot.' >&2
    exit 1
fi

if [[ ! -e "$root/.env" ]]; then
    infra=$(mktemp "$root/.env.XXXXXXXX")
    trap 'rm -f -- "$infra"' EXIT
    random_hex() { od -An -v -N"$1" -tx1 /dev/urandom | tr -d '[:space:]'; }
    printf 'POSTGRES_PASSWORD=%s\nRUSTFS_ACCESS_KEY=%s\nRUSTFS_SECRET_KEY=%s\n' \
        "$(random_hex 24)" "$(random_hex 10)" "$(random_hex 20)" > "$infra"
    mv -T -- "$infra" "$root/.env"
fi

compose() {
    local directory=$1
    shift
    docker compose --project-name chad-bot-staging --env-file "$root/.env" \
        --env-file "$directory/image.env" -f "$directory/staging/compose.yaml" "$@"
}

docker network inspect chad-bot-staging-edge >/dev/null 2>&1 ||
    docker network create chad-bot-staging-edge >/dev/null
previous=$(readlink "$root/current" || true)
compose "$release" config --quiet
compose "$release" pull app
if [[ -z "$previous" ]]; then
    compose "$release" up --detach --pull missing --wait --wait-timeout 120 postgres rustfs
    bash "$release/staging/seed.sh"
fi
if compose "$release" up --detach --pull missing --wait --wait-timeout 120; then
    ln -s "$release" "$release/current"
    mv -Tf "$release/current" "$root/current"
    exit 0
fi
if [[ -n "$previous" ]]; then
    compose "$previous" up --detach --pull never --wait --wait-timeout 120
fi
exit 1
