#!/bin/bash
set -euo pipefail

psql -h /var/run/postgresql -p 5432 -U postgres -d postgres <<'SQL'
CREATE ROLE app LOGIN PASSWORD 'app';
CREATE DATABASE appdb OWNER app;
\connect appdb
CREATE TABLE IF NOT EXISTS items (
  id serial PRIMARY KEY,
  title varchar(200) NOT NULL,
  body text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE items OWNER TO app;
GRANT ALL ON ALL TABLES IN SCHEMA public TO app;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO app;
SQL
