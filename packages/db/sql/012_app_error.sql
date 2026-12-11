-- Saját hibagyűjtés (a rendszer-hub „Hibák” oldala): a worker, a web, a hub és a böngésző
-- hibái és figyelmeztetései, ujjlenyomat szerint csoportosítva. Semmi nem megy külső szolgáltatásnak.
CREATE TABLE IF NOT EXISTS app_error (
  fingerprint text PRIMARY KEY,
  source      text NOT NULL,                -- worker | web | client | hub
  level       text NOT NULL,                -- error | warn
  kind        text NOT NULL,                -- naplócímke, útvonal vagy a hiba fajtája
  message     text NOT NULL,                -- a legutóbbi előfordulás szövege
  stack       text,
  context     jsonb,                        -- a legutóbbi előfordulás körülményei (útvonal, böngésző)
  count       integer NOT NULL DEFAULT 0,
  first_seen  timestamptz NOT NULL DEFAULT now(),
  last_seen   timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz                   -- megoldottnak jelölve; újra előfordulva NULL lesz
);
CREATE INDEX IF NOT EXISTS app_error_last_idx ON app_error (last_seen DESC);

-- naponkénti előfordulás (a hub idősorához)
CREATE TABLE IF NOT EXISTS app_error_day (
  fingerprint text NOT NULL REFERENCES app_error (fingerprint) ON DELETE CASCADE,
  day         date NOT NULL,
  n           integer NOT NULL,
  PRIMARY KEY (fingerprint, day)
);
