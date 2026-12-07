#!/usr/bin/env bash
set -euo pipefail
umask 077

production="$HOME/chad-bot"
staging="$HOME/chad-bot-staging"
stage_url=$(sed -n 's/^PUBLIC_URL=//p' "$staging/current/image.env")
prod_url=$(sed -n 's/^PUBLIC_URL=//p' "$production/current/image.env")
[[ "$stage_url" =~ ^https://[a-zA-Z0-9][a-zA-Z0-9.-]*\.[a-zA-Z0-9-]+$ && "${stage_url,,}" != "${prod_url,,}" ]]
stage_host=${stage_url#https://}

exec 9>"$production/deploy.lock"
flock -n 9
caddy=$(docker ps --filter 'label=com.docker.compose.project=chad-bot' \
    --filter 'label=com.docker.compose.service=caddy' --format '{{.ID}}')
app=$(docker ps --filter 'label=com.docker.compose.project=chad-bot-staging' \
    --filter 'label=com.docker.compose.service=app' --format '{{.ID}}')
[[ "$caddy" =~ ^[a-f0-9]+$ && "$app" =~ ^[a-f0-9]+$ ]]
[[ $(docker exec "$app" curl -fsS http://127.0.0.1:3000/health) == ok ]]

install -d -m 700 "$production/staging"
site=$(mktemp "$production/staging/site.XXXXXXXX")
remote=$(docker exec "$caddy" mktemp /tmp/chad-stage.XXXXXXXX)
trap 'rm -f -- "$site"; docker exec "$caddy" rm -f -- "$remote" >/dev/null 2>&1 || true' EXIT
cat > "$site" <<EOF
$stage_url {
    @reader_assets path /pdfjs/* /_next/static/*
    encode @reader_assets zstd gzip
    @uploads {
        method POST
        path /api/materials /api/proposals
    }
    request_body @uploads {
        max_size 150147456
    }
    reverse_proxy chad-bot-staging-app:3000
}
EOF
{
    # Older production releases still use the ambiguous service name.
    docker exec "$caddy" cat /etc/caddy/Caddyfile | sed \
        -e '/^import \/etc\/caddy\/staging\/\*\.caddy$/d' \
        -e 's/reverse_proxy app:3000$/reverse_proxy app.chad-bot_default:3000/'
    printf '\n'
    cat "$site"
} | docker exec -i "$caddy" sh -c 'cat > "$1"' sh "$remote"
docker exec "$caddy" caddy validate --config "$remote" --adapter caddyfile
if [[ $(docker inspect --format '{{if index .NetworkSettings.Networks "chad-bot-staging-edge"}}yes{{end}}' "$caddy") != yes ]]; then
    docker network connect chad-bot-staging-edge "$caddy"
fi
docker exec "$caddy" caddy reload --config "$remote" --adapter caddyfile
mv -T -- "$site" "$production/staging/site.caddy"
[[ $(curl -fsS --noproxy '*' --resolve "$stage_host:443:127.0.0.1" \
    --retry 8 --retry-all-errors --retry-delay 4 --max-time 10 "$stage_url/health") == ok ]]
for project in "$production" "$staging"; do
    url=$(sed -n 's/^PUBLIC_URL=//p' "$project/current/image.env")
    user=$(sed -n 's/^TELEGRAM_BOT_USERNAME=//p' "$project/current/image.env")
    config=$(curl -fsS --noproxy '*' --resolve "${url#https://}:443:127.0.0.1" \
        --max-time 10 "$url/api/config")
    if [[ -z "$user" || "$config" != *'"botUrl":"https://t.me/'"$user"'"'* ]]; then
        echo "Unexpected bot at $url/api/config" >&2
        exit 1
    fi
done
echo "Staging is ready at $stage_url"
