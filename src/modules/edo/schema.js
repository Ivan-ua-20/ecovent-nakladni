// Схема модуля «Документообіг»: документи (PDF), підписи КЕП і журнал дій.
export const schema = {
  name: 'edo',
  version: 1,
  tables: [
    // sha256 — відбиток файлу: файл після додавання не змінюється, інша версія — це новий документ.
    `CREATE TABLE IF NOT EXISTS edo_docs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'other',
      name TEXT NOT NULL,
      size INTEGER NOT NULL DEFAULT 0,
      parts INTEGER NOT NULL DEFAULT 0,
      sha256 TEXT NOT NULL,
      source TEXT DEFAULT '',
      source_ref TEXT DEFAULT '',
      created_by TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      deleted_at TEXT DEFAULT ''
    )`,
    `CREATE TABLE IF NOT EXISTS edo_doc_parts (
      doc_id INTEGER NOT NULL,
      n INTEGER NOT NULL,
      data TEXT NOT NULL,
      PRIMARY KEY (doc_id, n)
    )`,
    // p7s — підпис окремим файлом (base64). Ключі й паролі сюди не потрапляють і ніде не зберігаються.
    `CREATE TABLE IF NOT EXISTS edo_signs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      doc_id INTEGER NOT NULL,
      p7s TEXT NOT NULL,
      serial TEXT NOT NULL,
      signer TEXT DEFAULT '',
      code TEXT DEFAULT '',
      issuer TEXT DEFAULT '',
      created_by TEXT DEFAULT '',
      created_at TEXT NOT NULL
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS edo_signs_one ON edo_signs (doc_id, serial)`,
    `CREATE TABLE IF NOT EXISTS edo_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      doc_id INTEGER NOT NULL,
      at TEXT NOT NULL,
      who TEXT DEFAULT '',
      text TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS edo_events_doc ON edo_events (doc_id, id)`,
  ],
  columns: [],
};
