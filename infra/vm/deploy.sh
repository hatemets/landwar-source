#!/bin/bash
# deploy.sh [image-tag] - Start or update LandWar on this VM.
# The deploy workflow runs it over IAP SSH with the new tag. The startup
# script runs it with no tag at boot, which reuses the last deployed tag.
# Config comes from instance metadata (Terraform) and Secret Manager.
set -euo pipefail

DIR=/opt/landwar
TAG_FILE="$DIR/current-tag"
MD=http://metadata.google.internal/computeMetadata/v1/instance/attributes

md() {
    curl -fsS -H "Metadata-Flavor: Google" "$MD/$1" || true
}

exec 9>"$DIR/deploy.lock"
flock 9

TAG="${1:-}"
if [ -z "$TAG" ] && [ -f "$TAG_FILE" ]; then
    TAG="$(cat "$TAG_FILE")"
fi
if [ -z "$TAG" ]; then
    echo "No image tag yet. Run the deploy workflow."
    exit 0
fi
case "$TAG" in
    *[!A-Za-z0-9._-]*)
        echo "Bad image tag: $TAG" >&2
        exit 1
        ;;
esac

IMAGE="$(md landwar-image)"
CLOUDSQL="$(md landwar-cloudsql)"

# Server env: plain values from metadata, then each secret.
umask 077
{
    md landwar-env
    echo
    for pair in $(md landwar-secrets); do
        name="${pair%%=*}"
        secret="${pair#*=}"
        value="$(gcloud secrets versions access latest --secret="$secret")"
        printf '%s=%s\n' "$name" "$value"
    done
} > "$DIR/app.env.new"
mv "$DIR/app.env.new" "$DIR/app.env"

{
    echo "LANDWAR_IMAGE=$IMAGE:$TAG"
    echo "DOMAIN=$(md landwar-domain)"
    echo "ACME_EMAIL=$(md landwar-acme-email)"
    echo "CLOUDSQL_CONNECTION=$CLOUDSQL"
    if [ -n "$CLOUDSQL" ]; then
        echo "COMPOSE_PROFILES=cloudsql"
    fi
} > "$DIR/.env"

cd "$DIR"
# The 20 GB disk holds only a few images: drop the unused ones first, or the
# pull fails with "no space left on device". Rollback pulls from the registry.
docker image prune -af > /dev/null
docker compose pull --quiet

# Keep this build's app shell and hashed assets, so the games it archives
# stay replayable after later deploys: the server serves the shell at
# /v/<short-commit>/ (src/server/VersionedShells.ts). Hashed names never
# collide, so every build shares one folder, and each deploy adds only the
# files that changed. A failure here costs replays, not the deploy, which
# is why each step checks itself (set -e is off inside `keep_build ||`).
keep_build() {
    local versions="$DIR/versions" commit short
    mkdir -p "$versions"
    commit="$(docker run --rm --entrypoint cat "$IMAGE:$TAG" static/commit.txt | tr -d '[:space:]' | tr 'A-F' 'a-f')"
    short="${commit:0:7}"
    if ! [[ "$short" =~ ^[0-9a-f]{7}$ ]]; then
        echo "Image has no commit; not keeping its shell" >&2
        return 1
    fi
    # -u: a file already kept is newer than the image's copy, so it is skipped.
    docker run --rm --entrypoint sh -v "$versions:/out" "$IMAGE:$TAG" \
        -c 'cp -Ru static/assets static/_assets /out/' || return 1
    docker run --rm --env-file "$DIR/app.env" --entrypoint node_modules/.bin/tsx \
        "$IMAGE:$TAG" src/server/RenderStaticIndex.ts > "$versions/index-$short.html.new" ||
        return 1
    mv "$versions/index-$short.html.new" "$versions/index-$short.html" || return 1
    echo "Kept build $short for replays"
}
keep_build || echo "Could not keep this build for replays" >&2

# The app reads the kept builds. In an override file that this script
# writes, rather than in compose.yaml, so a deploy needs only this script.
cat > "$DIR/compose.override.yaml" << 'EOF'
services:
  app:
    environment:
      VERSIONS_DIR: /srv/versions
    volumes:
      - ./versions:/srv/versions:ro
EOF

# Games live in memory, so a restart ends them. Wait until no game is
# running, for at most DRAIN_MAX_SECONDS. New games can still start while
# we wait. A server build without /api/running_games gives no count, so
# the wait ends at once.
DRAIN_MAX_SECONDS="${DRAIN_MAX_SECONDS:-1800}"
app="$(docker compose ps -q app 2>/dev/null || true)"
if [ -n "$app" ] && [ "$(docker inspect -f '{{.Config.Image}}' "$app")" != "$IMAGE:$TAG" ]; then
    waited=0
    while [ "$waited" -lt "$DRAIN_MAX_SECONDS" ]; do
        running="$(docker exec "$app" curl -fsS http://127.0.0.1:3000/api/running_games 2>/dev/null \
            | sed -n 's/.*"running":\([0-9]*\).*/\1/p' || true)"
        if [ -z "$running" ] || [ "$running" -eq 0 ]; then
            break
        fi
        echo "Waiting for $running running game(s) to end (${waited}s of ${DRAIN_MAX_SECONDS}s)"
        sleep 30
        waited=$((waited + 30))
    done
fi

docker compose up -d --remove-orphans

# Wait for the app health check. Keep the old tag on failure.
for _ in $(seq 1 60); do
    status="$(docker inspect -f '{{.State.Health.Status}}' "$(docker compose ps -q app)" 2>/dev/null || echo starting)"
    if [ "$status" = healthy ]; then
        echo "$TAG" > "$TAG_FILE"
        docker image prune -af > /dev/null
        echo "Deployed $IMAGE:$TAG"
        exit 0
    fi
    sleep 3
done

echo "App did not become healthy. Logs:" >&2
docker compose logs --tail 100 app >&2
exit 1
