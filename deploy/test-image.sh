#!/usr/bin/env bash
set -euo pipefail

export APP_IMAGE=${1:?Usage: bash deploy/test-image.sh IMAGE}
export POSTGRES_PASSWORD=image-test-postgres
export RUSTFS_ACCESS_KEY=image-test-access
export RUSTFS_SECRET_KEY=image-test-secret
export TELEGRAM_BOT_TOKEN=123:image-test
export TELEGRAM_BOT_USERNAME=image_test_bot
export TELEGRAM_ADMIN_ID=42
export PUBLIC_URL=https://image-test.example.org

directory=$(cd -- "$(dirname -- "$0")" && pwd)
temp=$(mktemp -d)
project="chad-image-test-$$-${RANDOM}"
cat > "$temp/compose.yaml" <<'YAML'
networks:
  default:
    internal: true
YAML

compose=(docker compose --project-name "$project" --env-file /dev/null
    --file "$directory/compose.yaml" --file "$temp/compose.yaml")
cleanup() {
    "${compose[@]}" down --volumes --remove-orphans >&2 || true
    rm -rf -- "$temp"
}
trap cleanup EXIT

if ! "${compose[@]}" up --detach --pull missing --wait --wait-timeout 90 app; then
    "${compose[@]}" logs --no-color app postgres rustfs >&2
    exit 1
fi

"${compose[@]}" exec -T app pdftoppm -v
"${compose[@]}" exec -T -e HOME=/tmp app soffice --version
worker=$("${compose[@]}" exec -T app find /app/web/out/pdfjs -name pdf.worker.mjs)
"${compose[@]}" exec -T app curl -fsS --max-time 10 -o /dev/null "http://127.0.0.1:3000${worker#/app/web/out}"

for asset in "$directory"/../web/public/assets/*; do
    name=${asset##*/}
    case "$name" in
        *.png) mime=image/png ;;
        *.svg) mime=image/svg+xml ;;
        *.woff2) mime=font/woff2 ;;
        *.txt) mime='text/plain; charset=utf-8' ;;
        *) echo "Unexpected asset type: $name" >&2; exit 1 ;;
    esac

    if ! "${compose[@]}" exec -T app curl -fsS --max-time 10 --write-out '%{http_code} %{content_type}\n' \
            "http://127.0.0.1:3000/assets/$name" |
        cmp -s -- <(cat -- "$asset"; printf '200 %s\n' "$mime") -; then
        echo "Release image did not serve /assets/$name with the expected content and media type." >&2
        exit 1
    fi
done

echo "Release image serves all branding assets."
