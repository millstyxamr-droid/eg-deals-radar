const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');
const fs = require('fs');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stmt-cache-'));
process.env.CATALOG_DB_PATH = path.join(tmpDir, 'catalog.db');
const db = require('../src/db');

test('db.prepare reuses one statement per SQL text', () => {
  const sql = 'SELECT COUNT(*) AS n FROM products WHERE asin = ?';
  const first = db.prepare(sql);
  const second = db.prepare(sql);
  assert.strictEqual(first, second);
  assert.strictEqual(second.get('missing').n, 0);
  assert.notStrictEqual(db.prepare('SELECT 1 AS one'), first);
});
