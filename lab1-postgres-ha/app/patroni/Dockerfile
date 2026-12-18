FROM postgres:16-bookworm

RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 python3-venv python3-pip curl \
    && python3 -m venv /opt/patroni \
    && /opt/patroni/bin/pip install --no-cache-dir "patroni[etcd3]==4.0.4" psycopg2-binary \
    && rm -rf /var/lib/apt/lists/*

COPY patroni.yml.tpl /etc/patroni/patroni.yml.tpl
COPY entrypoint.sh /usr/local/bin/entrypoint.sh
COPY post_init.sh /scripts/post_init.sh

RUN chmod +x /usr/local/bin/entrypoint.sh /scripts/post_init.sh \
    && mkdir -p /var/lib/postgresql/data /var/run/postgresql /etc/patroni \
    && chown -R postgres:postgres /var/lib/postgresql /var/run/postgresql /etc/patroni /scripts \
    && chmod 700 /var/lib/postgresql/data

USER postgres
HEALTHCHECK --interval=5s --timeout=3s --start-period=30s --retries=20 \
    CMD curl -fsS http://127.0.0.1:8008/health || exit 1

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
