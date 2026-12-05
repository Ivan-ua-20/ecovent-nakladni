// Схема модуля «Доступ для Claude (MCP)»: ключі, з якими ШІ-асистент читає дані сайту.
// version — підвищуйте при зміні схеми модуля: тоді міграція цього модуля виконається знову.

export const schema = {
  name: 'mcp',
  version: 1,
  tables: [
  // Ключ належить користувачу сайту й діє від його імені, але лише на читання. Зберігається тільки хеш ключа.
  `CREATE TABLE IF NOT EXISTS mcp_keys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    prefix TEXT NOT NULL DEFAULT '',
    hash TEXT NOT NULL UNIQUE,
    created_by TEXT DEFAULT '',
    created_at TEXT NOT NULL,
    last_used_at TEXT DEFAULT '',
    last_ip TEXT DEFAULT '',
    revoked_at TEXT DEFAULT '',
    revoked_by TEXT DEFAULT ''
  )`,
  `CREATE INDEX IF NOT EXISTS mcp_keys_user ON mcp_keys (user_id)`,
  ],
  columns: [

  ],
};
