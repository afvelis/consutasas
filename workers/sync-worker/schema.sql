-- Esquema D1 del libro ConsuTasas (base `consutasas-ledger`, binding DB).
-- Referencia de lo que YA existe en producción: el Worker no migra ni crea
-- tablas por su cuenta (no ejecuta DDL). Este archivo documenta el esquema
-- exacto y sirve para levantar una base nueva a mano:
--
--   npx wrangler d1 create consutasas-ledger
--   npx wrangler d1 execute consutasas-ledger --remote --file=schema.sql
--
-- Ojo: `--remote` apunta a la base real; revisar antes de ejecutar.

-- Documento único de settings/cuentas/periodos: una sola fila (id = 1) con `rev`
-- monótono. El Worker hace compare-and-swap sobre `rev` (WHERE meta_doc.rev = ?).
CREATE TABLE meta_doc (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  rev INTEGER NOT NULL,
  payload TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Historial de revisiones de meta (se poda a las últimas 50). `rev` es PK, así
-- que un INSERT con una rev ya escrita viola UNIQUE y aborta el batch: es lo que
-- desempata un CAS perdido.
CREATE TABLE meta_history (
  rev INTEGER PRIMARY KEY,
  payload TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Libro append-only. `payload` es el movimiento completo en JSON; `client_id`
-- es NULL en los movimientos del bootstrap (POST /ledger/bootstrap).
CREATE TABLE movements (
  seq INTEGER PRIMARY KEY,
  hash TEXT NOT NULL,
  client_id TEXT,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX idx_movements_hash ON movements(hash);

-- Índice parcial: los movimientos del bootstrap (client_id NULL) no colisionan
-- entre sí; un clientId repetido sí (idempotencia del POST /ledger/movement).
CREATE UNIQUE INDEX idx_movements_client_id ON movements(client_id) WHERE client_id IS NOT NULL;
