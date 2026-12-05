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
