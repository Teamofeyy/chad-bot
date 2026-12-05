#!/usr/bin/env bash
set -euo pipefail

directory=$(cd -- "$(dirname -- "$0")" && pwd -P)
nix=/nix/var/nix/profiles/default/bin/nix
profile=/nix/var/nix/profiles/chad-bot
service=chad-bot-docker.service

for existing in docker.service docker.socket; do
    if systemctl is-active --quiet "$existing" || systemctl is-enabled --quiet "$existing"; then
        echo "Stop and disable the existing $existing before installing $service." >&2
        exit 1
    fi
done

"$nix" --extra-experimental-features 'nix-command flakes' build \
    --no-link --no-update-lock-file --profile "$profile" "path:$directory"
"$profile/bin/docker" compose version

unit_changed=false
if ! cmp -s "$directory/$service" "/etc/systemd/system/$service"; then
    install -m 644 "$directory/$service" /etc/systemd/system/
    systemctl daemon-reload
    unit_changed=true
fi
systemctl enable "$service"

docker_pid=$(systemctl show --property=MainPID --value "$service")
dockerd=$(readlink -f "$profile/bin/dockerd")
# The Nix wrapper execs the real daemon from libexec.
if [[ "$unit_changed" == true || $(readlink "/proc/$docker_pid/exe" || :) != "${dockerd%/bin/dockerd}/libexec/docker/dockerd" ]]; then
    systemctl restart "$service"
fi
"$profile/bin/docker" info --format '{{.ServerVersion}}'
