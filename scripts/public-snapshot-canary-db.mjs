import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { verifyCanaryDoStorageEvidence } from './public-snapshot-canary-do-inspector.mjs';

export const CANARY_DATABASE = Object.freeze({
  worker: 'docentetuc-web-juntas-canary-1-2',
  name: 'docentetuc-sources-canary-1-2',
  id: '0979f2c2-0e96-4b5c-811b-adcccc2dbd6d',
});
const FIXTURE_PREFIX = 'fdci:canary:snapshot:20261127:';
const FIXTURE_HASH = 'fdci-public-snapshot-canary-20261127';
const RESTORE = [
  `DELETE FROM publications WHERE id LIKE '${FIXTURE_PREFIX}%' AND source='Capacitación Docente' AND content_hash='${FIXTURE_HASH}' AND EXISTS (SELECT 1 FROM import_gateway_identity WHERE id=1 AND database_name='${CANARY_DATABASE.name}' AND database_id='${CANARY_DATABASE.id}')`,
  'DROP TRIGGER public_snapshot_pub_insert', 'DROP TRIGGER public_snapshot_pub_update',
  'DROP TRIGGER public_snapshot_pub_delete', 'DROP TRIGGER public_snapshot_sync_insert',
  'DROP TRIGGER public_snapshot_sync_update', 'DROP TRIGGER public_snapshot_sync_delete',
  'DROP TABLE public_snapshot_revision', 'DROP TABLE fdci_import_checkpoint',
];
const IDENTITY_SQL = 'SELECT database_name,database_id FROM import_gateway_identity WHERE id=1';
const INVENTORY_SQL = "SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name";
const PUBLICATIONS_SQL = 'SELECT * FROM publications ORDER BY id';
const FIXTURE_COUNT_SQL = `SELECT count(*) AS count FROM publications WHERE id LIKE '${FIXTURE_PREFIX}%'`;

export function validateCanaryTarget(config) {
  assert.equal(config.name, CANARY_DATABASE.worker, 'Unexpected Worker');
  assert.deepEqual(config.d1_databases, [{ binding: 'DB', database_name: CANARY_DATABASE.name, database_id: CANARY_DATABASE.id }]);
  assert.equal(config.vars?.JUNTAS_CANARY_DATABASE_ID, CANARY_DATABASE.id);
}

async function resultOf(db, sql) {
  const result = await db.prepare(sql).all();
  assert.equal(result?.success, true, `D1 query failed: ${sql}`);
  return result.results;
}

async function effectiveIdentity(db) {
  const row = await db.prepare(IDENTITY_SQL).first();
  assert.equal(row?.database_name, CANARY_DATABASE.name, 'D1 destination name mismatch');
  assert.equal(row?.database_id, CANARY_DATABASE.id, 'D1 destination ID mismatch');
}

const digest = rows => createHash('sha256').update(JSON.stringify(rows)).digest('hex');
async function inventory(db) {
  return resultOf(db, INVENTORY_SQL);
}
async function publications(db) {
  return resultOf(db, PUBLICATIONS_SQL);
}
function migrationStatements() {
  return ['migrations/0032_fdci_import_checkpoint.sql', 'migrations/0101_public_snapshot_revision.sql']
    .flatMap(path => splitSql(readFileSync(path, 'utf8')));
}
export function canarySqlForPhase(phase) {
  const reads = [IDENTITY_SQL, INVENTORY_SQL, PUBLICATIONS_SQL];
  if (phase === 'baseline') return reads;
  if (phase === 'migrations') return [...reads, ...migrationStatements()];
  if (phase === 'fixture') return [...reads, FIXTURE_COUNT_SQL,
    ...splitSql(readFileSync('scripts/public-snapshot-canary-fixture.sql', 'utf8'))];
  if (phase === 'restore') return [...reads, ...RESTORE];
  throw new Error('Unsupported FDCI Canary SQL phase');
}
export function canaryMigrationStatements() { return migrationStatements(); }
function createdNames(statements) {
  return statements.flatMap(sql => {
    const match = sql.match(/^\s*CREATE\s+(?:TEMP(?:ORARY)?\s+)?(TABLE|TRIGGER|INDEX|VIEW)\s+(?:IF\s+NOT\s+EXISTS\s+)?["'`]?([\w]+)/i);
    return match ? [{ type: match[1].toLowerCase(), name: match[2] }] : [];
  });
}

export async function captureCanaryBaseline({ config, database, expectedMigrationObjects }) {
  validateCanaryTarget(config);
  const expectedNames = createdNames(migrationStatements()).sort((a,b) => a.name.localeCompare(b.name));
  assert.ok(Array.isArray(expectedMigrationObjects), 'Local Miniflare migration definitions are required');
  assert.ok(expectedMigrationObjects.every(object => typeof object.sql === 'string' && object.sql.length > 0),
    'Every migration definition must include exact sqlite_master SQL');
  assert.deepEqual(expectedMigrationObjects.map(({type,name}) => ({type,name}))
    .sort((a,b) => a.name.localeCompare(b.name)), expectedNames,
  'Local Miniflare migration inventory is incomplete or unexpected');
  await effectiveIdentity(database);
  const [objects, rows] = await Promise.all([inventory(database), publications(database)]);
  const forbidden = new Set(expectedNames.map(object => object.name));
  assert.ok(objects.every(object => !forbidden.has(object.name)), 'Canary migration objects already exist in baseline');
  assert.ok(rows.every(row => !String(row.id).startsWith(FIXTURE_PREFIX)), 'Canary fixture rows already exist in baseline');
  return { databaseName: CANARY_DATABASE.name, databaseId: CANARY_DATABASE.id, migrationObjects: expectedMigrationObjects,
    objectHash: digest(objects), objects, publicationCount: rows.length, publicationHash: digest(rows),
    publicationIds: rows.map(row => row.id).sort() };
}

async function assertBaselineData(database, baseline) {
  await effectiveIdentity(database);
  const rows = await publications(database);
  const historic = rows.filter(row => !String(row.id).startsWith(FIXTURE_PREFIX));
  assert.equal(historic.length, baseline.publicationCount, 'Historical publication count changed');
  assert.equal(digest(historic), baseline.publicationHash, 'Historical publication data changed');
  return rows;
}

async function assertMigrationInventory(database, baseline, statements) {
  const objects = await inventory(database);
  const oldNames = new Set(baseline.objects.map(object => object.name));
  assert.deepEqual(objects.filter(object => oldNames.has(object.name)), baseline.objects, 'Baseline schema changed');
  const expectedNames = createdNames(statements).filter(object => !oldNames.has(object.name))
    .sort((a,b) => a.name.localeCompare(b.name));
  const expected = baseline.migrationObjects.filter(object => !oldNames.has(object.name))
    .sort((a,b) => a.name.localeCompare(b.name));
  assert.deepEqual(expected.map(({type,name}) => ({type,name})), expectedNames,
    'Local Miniflare migration inventory differs from authorized migrations');
  const added = objects.filter(object => !oldNames.has(object.name)).sort((a,b) => a.name.localeCompare(b.name));
  assert.deepEqual(added, expected, 'Canary schema object SQL differs from local Miniflare definitions');
}

async function assertFixture(database, baseline, statements) {
  const rows = await assertBaselineData(database, baseline);
  const fixture = rows.filter(row => String(row.id).startsWith(FIXTURE_PREFIX));
  assert.equal(fixture.length, 152, 'Expected all 152 Canary publications');
  assert.ok(fixture.every(row => row.source === 'Capacitación Docente' && row.content_hash === FIXTURE_HASH), 'Unexpected row under Canary fixture prefix');
  await assertMigrationInventory(database, baseline, statements);
}

async function inspectRestoreState(database, baseline) {
  const rows = await assertBaselineData(database, baseline);
  const fixture = rows.filter(row => String(row.id).startsWith(FIXTURE_PREFIX));
  const expectedIds = new Set(Array.from({ length: 152 }, (_, index) => `${FIXTURE_PREFIX}${String(index + 1).padStart(3, '0')}`));
  assert.ok(fixture.length === 0 || fixture.length === expectedIds.size,
    'Canary fixture is partially present; restoration requires manual reconciliation');
  assert.ok(fixture.every(row => expectedIds.has(row.id) && row.source === 'Capacitación Docente' &&
    row.content_hash === FIXTURE_HASH), 'Unexpected row under Canary fixture prefix');

  const objects = await inventory(database);
  const baselineNames = new Set(baseline.objects.map(object => object.name));
  assert.deepEqual(objects.filter(object => baselineNames.has(object.name)), baseline.objects,
    'Baseline schema changed');
  const expected = baseline.migrationObjects.filter(object => !baselineNames.has(object.name));
  const expectedByName = new Map(expected.map(object => [object.name, object]));
  const added = objects.filter(object => !baselineNames.has(object.name));
  assert.ok(added.every(object => expectedByName.has(object.name)),
    'Unexpected schema object appeared during restoration');
  for (const object of added)
    assert.deepEqual(object, expectedByName.get(object.name),
      `Canary schema object SQL differs from local Miniflare definition: ${object.name}`);
  const addedNames = new Set(added.map(object => object.name));
  if ([...addedNames].some(name => name.startsWith('public_snapshot_') && name !== 'public_snapshot_revision'))
    assert.ok(addedNames.has('public_snapshot_revision'),
      'Snapshot trigger remains without its revision table');
  if (!addedNames.has('fdci_import_checkpoint'))
    assert.equal(added.length, 0, 'Checkpoint table is absent while Canary schema objects remain');
  return { fixtureCount: fixture.length, added };
}

function assertSuccessful(result, statement) {
  assert.equal(result?.success, true, `D1 did not confirm SQL success: ${statement}`);
}

export async function runCanarySql({ config, database, phase, baseline, closeCanary }) {
  validateCanaryTarget(config);
  assert.ok(database && typeof database.prepare === 'function', 'The configured D1 handle is required');
  await effectiveIdentity(database);
  assert.ok(['migrations', 'fixture', 'restore'].includes(phase), 'Unknown Canary SQL phase');
  assert.equal(baseline?.databaseName, CANARY_DATABASE.name, 'A verified baseline is required');
  assert.equal(baseline?.databaseId, CANARY_DATABASE.id, 'Baseline database identity mismatch');
  const migrations = await migrationStatements();
  let statements = phase === 'migrations' ? migrations : phase === 'fixture'
    ? splitSql(readFileSync('scripts/public-snapshot-canary-fixture.sql', 'utf8')) : RESTORE;

  if (phase === 'migrations') {
    const [objects, rows] = await Promise.all([inventory(database), publications(database)]);
    assert.equal(digest(objects), baseline.objectHash, 'Initial schema no longer matches baseline');
    assert.equal(digest(rows), baseline.publicationHash, 'Initial publication data no longer matches baseline');
  } else if (phase === 'fixture') {
    await assertBaselineData(database, baseline);
    await assertMigrationInventory(database, baseline, migrations);
    assert.equal((await database.prepare(FIXTURE_COUNT_SQL).first()).count, 0,
      'Fixture rows already exist; refusing to duplicate');
  } else {
    assert.equal(typeof closeCanary, 'function', 'Verified Durable Object closure is required before restoration');
    const closed = await closeCanary();
    assert.equal(closed?.status, 200, 'Durable Object close did not return HTTP 200');
    assert.equal((await closed.json()).closed, true, 'Durable Object close was not confirmed');
    assert.ok(closed?.storageEvidence, 'Persisted Cloudflare DO inspector evidence is required before restoration');
    await verifyCanaryDoStorageEvidence(closed.storageEvidence);
    await effectiveIdentity(database);
    const state = await inspectRestoreState(database, baseline);
    const addedNames = new Set(state.added.map(object => object.name));
    statements = RESTORE.filter(statement => {
      if (statement.startsWith('DELETE FROM publications')) return state.fixtureCount > 0;
      const match = statement.match(/^DROP (?:TRIGGER|TABLE) ([\w]+)/);
      return match && addedNames.has(match[1]);
    });
  }

  const completed = [], manifest = [];
  for (const statement of statements) {
    try {
      await effectiveIdentity(database);
      const result = await database.prepare(statement).run();
      assertSuccessful(result, statement);
    } catch (cause) {
      const error = new Error(`Canary SQL outcome ambiguous after ${completed.length} confirmed statements; inspect D1 before continuing.`);
      error.cause = cause;
      error.completed = [...completed];
      throw error;
    }
    completed.push(statement);
    manifest.push({ phase, sequence: completed.length, sql: statement });
  }
  if (phase === 'fixture') await assertFixture(database, baseline, migrations);
  if (phase === 'restore') {
    const [objects, rows] = await Promise.all([inventory(database), publications(database)]);
    assert.deepEqual(objects, baseline.objects, 'Restored schema differs from baseline');
    assert.equal(rows.length, baseline.publicationCount, 'Restored publication count differs from baseline');
    assert.equal(digest(rows), baseline.publicationHash, 'Restored historical publications differ from baseline');
    assert.equal(rows.filter(row => String(row.id).startsWith(FIXTURE_PREFIX)).length, 0, 'Fixture rows remain after restore');
  }
  return { statements: completed.length, manifest };
}

// Keep CREATE TRIGGER bodies intact: their internal semicolons are not statement boundaries.
export function splitSql(sql) {
  const statements=[]; let part='',quote=null,lineComment=false,blockComment=false,triggerBody=false,caseDepth=0;
  for(let i=0;i<sql.length;){
    const c=sql[i],next=sql[i+1];
    if(lineComment){if(c==='\n'){lineComment=false;part+='\n';}i++;continue;}
    if(blockComment){if(c==='*'&&next==='/'){blockComment=false;i+=2;}else i++;continue;}
    if(!quote&&c==='-'&&next==='-'){lineComment=true;i+=2;continue;}
    if(!quote&&c==='/'&&next==='*'){blockComment=true;i+=2;continue;}
    if(quote){part+=c;if(c===quote&&next===quote){part+=next;i+=2;continue;}if(c===quote)quote=null;i++;continue;}
    if(c==="'"||c==='"'||c==='`'){quote=c;part+=c;i++;continue;}
    if(/[A-Za-z_]/.test(c)){
      let end=i+1;while(/[A-Za-z0-9_]/.test(sql[end]||''))end++;
      const word=sql.slice(i,end);part+=word;i=end;
      if(/^\s*CREATE\s+(?:TEMP(?:ORARY)?\s+)?TRIGGER\b/i.test(part)){
        if(word.toUpperCase()==='BEGIN')triggerBody=true;
        else if(triggerBody&&word.toUpperCase()==='CASE')caseDepth++;
        else if(triggerBody&&word.toUpperCase()==='END'){if(caseDepth)caseDepth--;else triggerBody=false;}
      }
      continue;
    }
    if(c===';'&&!triggerBody){if(part.trim())statements.push(part.trim());part='';caseDepth=0;}
    else part+=c;
    i++;
  }
  if(part.trim())statements.push(part.trim());
  return statements;
}
