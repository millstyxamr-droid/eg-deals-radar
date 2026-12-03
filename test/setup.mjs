// Never let the test suite open (and migrate) the real data/catalog.db
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

if (!process.env.CATALOG_DB_PATH) {
  process.env.CATALOG_DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'catalog-test-')), 'catalog.db');
}
