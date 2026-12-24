// Creates the D1 database and R2 bucket if they don't exist yet, and writes the
// database id into wrangler.jsonc. Safe to run on every deploy.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const DB_NAME = 'proof-of-leaf';
const BUCKET = 'proof-of-leaf-photos';
const CONFIG = new URL('../wrangler.jsonc', import.meta.url);

const wrangler = (...args) =>
  execFileSync('npx', ['wrangler', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

// D1
const dbs = JSON.parse(wrangler('d1', 'list', '--json'));
let db = dbs.find((d) => d.name === DB_NAME);
if (!db) {
  console.log(`Creating D1 database ${DB_NAME}`);
  wrangler('d1', 'create', DB_NAME);
  db = JSON.parse(wrangler('d1', 'list', '--json')).find((d) => d.name === DB_NAME);
  if (!db) throw new Error('D1 database was not created');
}
const id = db.uuid || db.id;
const config = readFileSync(CONFIG, 'utf8');
const updated = config.replace(/("database_id":\s*")[^"]*(")/, `$1${id}$2`);
if (updated !== config) writeFileSync(CONFIG, updated);
console.log(`D1 ${DB_NAME}: ${id}`);

// R2
try {
  wrangler('r2', 'bucket', 'create', BUCKET);
  console.log(`Created R2 bucket ${BUCKET}`);
} catch (err) {
  const out = `${err.stdout}${err.stderr}`;
  if (!/already exists|10004/i.test(out)) {
    console.error(out);
    throw err;
  }
  console.log(`R2 bucket ${BUCKET} exists`);
}
