const CHUNK_BYTES = 1024 * 1024;
const PAGE_SIZE = 100;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export class SQLiteShareStorage {
  constructor(storage) {
    this.storage = storage;
    this.sql = storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS share_objects (
      key TEXT PRIMARY KEY,
      size INTEGER NOT NULL,
      summary TEXT
    ) WITHOUT ROWID`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS share_chunks (
      key TEXT NOT NULL,
      position INTEGER NOT NULL,
      bytes BLOB NOT NULL,
      PRIMARY KEY (key, position)
    ) WITHOUT ROWID`);
  }

  async put(key, value, options = {}) {
    const bytes = typeof value === 'string' ? encoder.encode(value) : value;
    const summary = options.customMetadata?.summary ?? null;

    this.storage.transactionSync(() => {
      this.sql.exec(`INSERT INTO share_objects (key, size, summary) VALUES (?, ?, ?)
        ON CONFLICT (key) DO UPDATE SET size = excluded.size, summary = excluded.summary`, key, bytes.byteLength, summary);
      this.sql.exec('DELETE FROM share_chunks WHERE key = ?', key);
      for (let offset = 0; offset < bytes.byteLength; offset += CHUNK_BYTES) {
        const start = bytes.byteOffset + offset;
        const end = Math.min(start + CHUNK_BYTES, bytes.byteOffset + bytes.byteLength);
        const chunk = bytes.buffer.slice(start, end);
        this.sql.exec('INSERT INTO share_chunks (key, position, bytes) VALUES (?, ?, ?)', key, offset, chunk);
      }
    });
  }

  async head(key) {
    const [object] = this.sql.exec('SELECT size FROM share_objects WHERE key = ?', key);
    return object ?? null;
  }

  async get(key) {
    const [object] = this.sql.exec('SELECT size FROM share_objects WHERE key = ?', key);
    if (!object) return null;

    const body = new Uint8Array(object.size);
    for (const chunk of this.sql.exec('SELECT position, bytes FROM share_chunks WHERE key = ? ORDER BY position', key)) {
      body.set(new Uint8Array(chunk.bytes), chunk.position);
    }
    return { size: object.size, body, json: () => JSON.parse(decoder.decode(body)) };
  }

  async list({ prefix, cursor = '' }) {
    // Object keys consist of fixed ASCII prefixes, hexadecimal IDs, and file suffixes.
    const entries = [...this.sql.exec(`SELECT key, summary FROM share_objects
      WHERE key >= ? AND key < ? AND key > ? ORDER BY key LIMIT ?`, prefix, `${prefix}\uffff`, cursor, PAGE_SIZE + 1)];
    const truncated = entries.length > PAGE_SIZE;
    const objects = entries.slice(0, PAGE_SIZE).map(({ key, summary }) => ({
      key,
      customMetadata: summary === null ? {} : { summary },
    }));
    return { objects, truncated, cursor: truncated ? objects.at(-1).key : undefined };
  }

  async delete(keys) {
    this.storage.transactionSync(() => {
      for (const key of [keys].flat()) {
        this.sql.exec('DELETE FROM share_chunks WHERE key = ?', key);
        this.sql.exec('DELETE FROM share_objects WHERE key = ?', key);
      }
    });
  }
}
