# Imagen de herramientas para la PoC del backup con WAL (docs/backup-externo-b2.md §10).
# Trae los binarios de PostgreSQL 17 (pg_basebackup, pg_ctl para restaurar) + rclone 1.76
# (la misma versión del VPS) + zstd. En producción los scripts corren en el host del VPS.
FROM rclone/rclone:1.76 AS rclone
FROM postgres:17
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends zstd ca-certificates >/dev/null \
 && rm -rf /var/lib/apt/lists/*
COPY --from=rclone /usr/local/bin/rclone /usr/local/bin/rclone
COPY scripts/ /opt/backup-wal/
RUN chmod 755 /opt/backup-wal/*.sh && mkdir -p /root/.config/rclone && touch /root/.config/rclone/rclone.conf
ENV PATH=/opt/backup-wal:$PATH
