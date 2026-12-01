import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';

export type Db = Database.Database;

/** Spec §6, plus: simulated on every record, full signed receipt body, received_raw (what the seller got on-chain), poll bookkeeping in meta.
 * Board rows (addendum A) carry their own label: a SIMULATED payment can have a real board transaction. */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY, seller_id TEXT NOT NULL, flow_id TEXT NOT NULL UNIQUE, payment_request_id TEXT NOT NULL,
  terms_json TEXT NOT NULL, terms_hash TEXT NOT NULL, price_usd REAL NOT NULL, sla_seconds INTEGER NOT NULL,
  created_at TEXT NOT NULL, simulated INTEGER NOT NULL, induced_fault TEXT, induced_reporting_off INTEGER NOT NULL DEFAULT 0, induced_false_claim INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS payments (
  order_id TEXT PRIMARY KEY REFERENCES orders(id), status TEXT, status_reason TEXT, tx_hash TEXT, network TEXT, payer TEXT,
  pay_to TEXT, token_total_raw TEXT, attribution_verified INTEGER, settled_at TEXT, last_polled_at TEXT, raw_json TEXT, received_raw TEXT,
  simulated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS transfers (
  id TEXT PRIMARY KEY, order_id TEXT REFERENCES orders(id), seller_id TEXT NOT NULL, from_addr TEXT NOT NULL, to_addr TEXT NOT NULL,
  token TEXT NOT NULL, amount_raw TEXT NOT NULL, tx_hash TEXT, block_time TEXT NOT NULL, simulated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS delivery_attempts (
  id INTEGER PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id), n INTEGER NOT NULL, http_status INTEGER,
  latency_ms REAL NOT NULL, error TEXT, at TEXT NOT NULL, simulated INTEGER NOT NULL, UNIQUE(order_id, n)
);
CREATE TABLE IF NOT EXISTS receipts (
  order_id TEXT PRIMARY KEY REFERENCES orders(id), outcome TEXT NOT NULL, delivered_payload_hash TEXT, attempts_json TEXT NOT NULL,
  buyer_sig TEXT NOT NULL, sig_valid INTEGER NOT NULL, terms_match INTEGER NOT NULL, signed_at TEXT NOT NULL, body_json TEXT NOT NULL,
  simulated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS heartbeats (agent TEXT NOT NULL, ts TEXT NOT NULL, simulated INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS heartbeats_by_time ON heartbeats(agent, ts);
CREATE TABLE IF NOT EXISTS verdicts (
  order_id TEXT PRIMARY KEY REFERENCES orders(id), verdict TEXT NOT NULL, flags_json TEXT NOT NULL, rule_fired TEXT NOT NULL,
  rule_version INTEGER NOT NULL, decided_at TEXT NOT NULL, simulated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS anchors (
  case_id TEXT NOT NULL, order_id TEXT NOT NULL REFERENCES orders(id), evidence_hash TEXT NOT NULL, chain_id INTEGER NOT NULL,
  tx_hash TEXT, uri TEXT NOT NULL, anchored_at TEXT NOT NULL,
  PRIMARY KEY (case_id, chain_id)
);
CREATE TABLE IF NOT EXISTS board_commitments (
  order_id TEXT PRIMARY KEY REFERENCES orders(id), commitment TEXT NOT NULL, deliver_by TEXT NOT NULL, commit_tx TEXT, committed_at TEXT NOT NULL, simulated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS board_deliveries (
  order_id TEXT PRIMARY KEY REFERENCES orders(id), ciphertext_hash TEXT NOT NULL, ciphertext_hex TEXT NOT NULL, deliver_tx TEXT, delivered_at TEXT NOT NULL,
  late INTEGER NOT NULL, simulated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS board_reveals (
  order_id TEXT PRIMARY KEY REFERENCES orders(id), ephemeral_priv TEXT NOT NULL, reveal_tx TEXT, revealed_at TEXT NOT NULL, key_matches INTEGER NOT NULL,
  decrypted_hash TEXT, commitment_match INTEGER NOT NULL, schema_valid INTEGER NOT NULL, simulated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS board_proofs (
  order_id TEXT PRIMARY KEY REFERENCES orders(id), shared_point TEXT NOT NULL, proof TEXT NOT NULL, proof_tx TEXT, proved_at TEXT NOT NULL, proof_valid INTEGER NOT NULL,
  decrypted_hash TEXT, commitment_match INTEGER NOT NULL, schema_valid INTEGER NOT NULL, simulated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY, order_id TEXT, source TEXT NOT NULL, type TEXT NOT NULL, payload_json TEXT NOT NULL, at TEXT NOT NULL,
  simulated INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS events_by_order ON events(order_id, at);
CREATE TRIGGER IF NOT EXISTS events_no_update BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT, 'events is append-only'); END;
CREATE TRIGGER IF NOT EXISTS events_no_delete BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT, 'events is append-only'); END;
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

export function openDb(file: string): Db {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  const columns = db.pragma('table_info(orders)') as { name: string }[];
  if (!columns.some((c) => c.name === 'induced_false_claim')) db.exec('ALTER TABLE orders ADD COLUMN induced_false_claim INTEGER NOT NULL DEFAULT 0');
  return db;
}
