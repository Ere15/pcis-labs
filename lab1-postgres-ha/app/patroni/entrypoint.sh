#!/bin/bash
set -euo pipefail

: "${PATRONI_NAME:?PATRONI_NAME is required}"
sed "s/__NODE__/${PATRONI_NAME}/g" /etc/patroni/patroni.yml.tpl > /tmp/patroni.yml
exec /opt/patroni/bin/patroni /tmp/patroni.yml
