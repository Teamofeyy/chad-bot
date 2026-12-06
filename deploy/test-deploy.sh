#!/usr/bin/env bash
set -euo pipefail

temp=$(mktemp -d)
trap 'rm -rf -- "$temp"' EXIT
mkdir "$temp/bin" "$temp/first" "$temp/second"

cat > "$temp/bin/docker" <<'SH'
#!/usr/bin/env bash
case "$*" in
    *' exec -T app printenv PUBLIC_URL') echo 'https://ci.example.org';;
    *' up --detach '*) printf '%s\n' "$*" >> "$DEPLOY_TEST_LOG";;
    *' run --rm --no-deps -T app sh '*) tar -tf - | sort > "$DEPLOY_TEST_LOG.fixtures";;
esac
SH
cat > "$temp/bin/curl" <<'SH'
#!/usr/bin/env bash
printf '%s\n' "$DEPLOY_TEST_HEALTH"
SH
chmod +x "$temp/bin/"*
export PATH="$temp/bin:$PATH" DEPLOY_TEST_LOG="$temp/log"

directory=$(dirname -- "$0")
for release in first second; do
    cp "$directory/deploy.sh" "$temp/$release/"
done

DEPLOY_TEST_HEALTH=ok bash "$temp/first/deploy.sh"
[[ $(readlink "$temp/current") == "$temp/first" ]]
grep -Eq '^POSTGRES_PASSWORD=[a-f0-9]{48}$' "$temp/.env"
grep -Eq '^RUSTFS_ACCESS_KEY=[a-f0-9]{20}$' "$temp/.env"
grep -Eq '^RUSTFS_SECRET_KEY=[a-f0-9]{40}$' "$temp/.env"
[[ $(stat -c '%a' "$temp/.env") == 600 ]]
cp "$temp/.env" "$temp/initial.env"
if DEPLOY_TEST_HEALTH=unexpected bash "$temp/second/deploy.sh"; then
    echo 'Deployment with a failed probe reported success.' >&2
    exit 1
fi
[[ $(readlink "$temp/current") == "$temp/first" ]]
cmp "$temp/.env" "$temp/initial.env"
grep -Fq -- "$temp/first/compose.yaml up --detach --pull never" "$DEPLOY_TEST_LOG"

fixture_home="$temp/home"
production="$fixture_home/chad-bot/current"
stage="$fixture_home/chad-bot-staging/release/staging"
mkdir -p "$production" "$stage/fixtures"
cp "$directory/staging/"{deploy.sh,seed.sh,fixtures.tsv} "$stage/"
cp "$directory/../web/public/demo/"{lecture.pdf,exercises.docx,slides.pptx,exercises.txt} "$stage/fixtures/"
cat > "$production/image.env" <<'ENV'
PUBLIC_URL=https://production.example.org
TELEGRAM_BOT_TOKEN=123:production
TELEGRAM_BOT_USERNAME=production_bot
ENV
stage_config() {
    printf 'PUBLIC_URL=%s\nTELEGRAM_BOT_TOKEN=%s\nTELEGRAM_BOT_USERNAME=staging_bot\n' "$1" "$2" > "$stage/../image.env"
}
stage_config https://stage.example.org 123:rotated
if bash "$stage/deploy.sh"; then
    echo 'Staging accepted the production bot ID.' >&2
    exit 1
fi
stage_config https://production.example.org 456:stage
if bash "$stage/deploy.sh"; then
    echo 'Staging accepted the production hostname.' >&2
    exit 1
fi
stage_config https://stage.example.org 456:stage
bash "$stage/deploy.sh"
[[ $(readlink "$fixture_home/chad-bot-staging/current") == "$fixture_home/chad-bot-staging/release" ]]
grep -Fq -- '--project-name chad-bot-staging' "$DEPLOY_TEST_LOG"
cmp -s "$DEPLOY_TEST_LOG.fixtures" <(printf '%s\n' exercises.docx exercises.txt fixtures.tsv lecture.pdf slides.pptx)
