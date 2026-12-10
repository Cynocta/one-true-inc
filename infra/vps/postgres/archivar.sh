#!/bin/sh
# archive_command de PostgreSQL (OneTrue): copia atómica del segmento a /var/lib/postgresql/wal-archive
# (carpeta montada del host: /opt/supabase/volumes/db/wal-archive). Es local, así que nunca se
# traba por la red; wal-subir.sh (host, cada minuto) lo sube cifrado a B2.
# Si el archivo ya existe idéntico (reintento tras una caída) es éxito; si existe distinto, falla
# y Postgres reintenta y conserva el WAL: el monitor avisa.
d=/var/lib/postgresql/wal-archive
f="$d/$2"
if [ -f "$f" ]; then cmp -s "$1" "$f"; exit $?; fi
cp "$1" "$f.tmp" && sync "$f.tmp" && mv "$f.tmp" "$f"
