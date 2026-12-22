#!/bin/sh

if [ -f /.env-file/.env ]; then
    set -o allexport
    . /.env-file/.env
    set +o allexport
fi

# The host decides whether OpenSSL runs in FIPS mode. Without this check, the login would silently run without FIPS.
if [ "${ZITADEL_FIPS_REQUIRED}" = "true" ] && ! node -e 'process.exit(require("node:crypto").getFips() === 1 ? 0 : 1)'; then
    echo "FIPS mode is required but not active. Run this container on a host that has FIPS mode enabled." >&2
    exit 1
fi

if [ -n "${ZITADEL_SERVICE_USER_TOKEN_FILE}" ]; then
    echo "ZITADEL_SERVICE_USER_TOKEN_FILE=${ZITADEL_SERVICE_USER_TOKEN_FILE} is set. Awaiting file and reading token."
    while [ ! -f "${ZITADEL_SERVICE_USER_TOKEN_FILE}" ]; do
        sleep 2
    done
    echo "token file found, reading token"
    export ZITADEL_SERVICE_USER_TOKEN=$(cat "${ZITADEL_SERVICE_USER_TOKEN_FILE}")
fi

# Log OTEL configuration on startup (if enabled)
if [ -n "${OTEL_EXPORTER_OTLP_ENDPOINT}" ]; then
    echo "OTEL enabled: service=${OTEL_SERVICE_NAME:-zitadel-login}, endpoint=${OTEL_EXPORTER_OTLP_ENDPOINT}"
fi

exec $@
