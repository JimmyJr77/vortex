import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import pg from 'pg'

const connectionString = process.env.STORE_CATALOG_TEST_DATABASE_URL
if (connectionString) {
  const url = new URL(connectionString)
  if (!['postgres:', 'postgresql:'].includes(url.protocol)
    || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    || !/^vortex_store_test(?:_[a-z0-9_]+)?$/.test(url.pathname.slice(1))
    || process.env.NODE_ENV === 'production' || url.search || url.hash) {
    throw new Error('Store catalog migration tests require a dedicated local vortex_store_test database.')
  }
}
const sql = await readFile(new URL('../../migrations/885_vortex_shirt_adult_xxl.sql', import.meta.url), 'utf8')

async function fixture(run) {
  const db = new pg.Client({ connectionString })
  await db.connect()
  try {
    await db.query('BEGIN')
    const schema = `store_${randomUUID().replaceAll('-', '')}`
    await db.query(`CREATE SCHEMA ${schema}; SET LOCAL search_path TO ${schema}`)
    await db.query(`
      CREATE TABLE facility(id bigint PRIMARY KEY, name text);
      CREATE TABLE store_product(
        id bigint PRIMARY KEY, facility_id bigint REFERENCES facility(id), sku text, name text, description text,
        price_cents integer, inventory_quantity integer, is_public boolean, is_active boolean,
        sort_order integer, updated_at timestamptz DEFAULT '2026-11-01T00:00:00Z', UNIQUE(facility_id, sku)
      );
      CREATE TABLE store_order_item(id bigint PRIMARY KEY, product_id bigint REFERENCES store_product(id),
        product_name text, sku text, quantity integer);
      CREATE TABLE store_inventory_adjustment(id bigint PRIMARY KEY, product_id bigint REFERENCES store_product(id), quantity_delta integer);
      CREATE TABLE store_action_audit(id bigserial PRIMARY KEY, facility_id bigint, actor_user_id bigint,
        actor_label text, action text, entity_type text, entity_id bigint, details jsonb, occurred_at timestamptz DEFAULT now());
      INSERT INTO facility VALUES (1,'Vortex Athletics'), (2,'Another Gym');
      INSERT INTO store_product(id,facility_id,sku,name,description,price_cents,inventory_quantity,is_public,is_active,sort_order)
      VALUES
        (11,1,'VTX-TS-001-RED-YXXL','Vortex T-Shirt: Failed? (Red Youth XXL)','Red tee in Youth XXL.',2500,24,true,true,12),
        (7,1,'VTX-TS-001-RED-YXS','Vortex T-Shirt: Failed? (Red Youth XS)','Red tee in Youth XS.',2500,100,true,true,8),
        (21,2,'VTX-TS-001-RED-YXXL','Vortex T-Shirt: Failed? (Red Youth XXL)','Another facility stock.',2700,50,true,true,12);
      INSERT INTO store_order_item VALUES (40,11,'Vortex T-Shirt: Failed? (Red Youth XXL)','VTX-TS-001-RED-YXXL',2);
      INSERT INTO store_inventory_adjustment VALUES (50,11,-2);
      INSERT INTO store_action_audit(facility_id,actor_label,action,entity_type,entity_id,details)
      VALUES(1,'Staff','inventory_adjusted','inventory',11,'{"quantityDelta":-2}');
    `)
    await run(db)
  } finally {
    await db.query('ROLLBACK')
    await db.end()
  }
}

test('shirt size correction preserves product identity, stock, price, orders, and prior audit on rerun', { skip: !connectionString }, async () => {
  await fixture(async db => {
    const before = (await db.query('SELECT * FROM store_product ORDER BY id')).rows
    const originalAudit = (await db.query('SELECT * FROM store_action_audit')).rows
    const history = (await db.query('SELECT * FROM store_order_item')).rows
    const stockHistory = (await db.query('SELECT * FROM store_inventory_adjustment')).rows
    await db.query(sql)
    const after = (await db.query('SELECT * FROM store_product ORDER BY id')).rows
    const target = after.find(row => row.id === '11')
    assert.deepEqual(target, {
      ...before.find(row => row.id === '11'),
      sku: 'VTX-TS-001-RED-AXXL', name: 'Vortex T-Shirt: Failed? (Red Adult XXL)',
      description: 'Red tee in Adult XXL.', updated_at: target.updated_at,
    })
    assert.deepEqual(after.filter(row => row.id !== '11'), before.filter(row => row.id !== '11'))
    assert.deepEqual((await db.query('SELECT * FROM store_order_item')).rows, history)
    assert.deepEqual((await db.query('SELECT * FROM store_inventory_adjustment')).rows, stockHistory)
    const audit = (await db.query('SELECT * FROM store_action_audit ORDER BY id')).rows
    assert.equal(audit.length, 2)
    assert.deepEqual(audit[0], originalAudit[0])
    assert.equal(audit[1].entity_id, '11')
    assert.equal(audit[1].details.changes.sku.after, 'VTX-TS-001-RED-AXXL')
    await db.query(sql)
    assert.deepEqual((await db.query('SELECT * FROM store_product ORDER BY id')).rows, after)
    assert.deepEqual((await db.query('SELECT * FROM store_action_audit ORDER BY id')).rows, audit)
  })
})

test('a preexisting Adult XXL SKU blocks correction without merging or resetting inventory', { skip: !connectionString }, async () => {
  await fixture(async db => {
    await db.query(`INSERT INTO store_product(id,facility_id,sku,name,inventory_quantity)
      VALUES(12,1,'VTX-TS-001-RED-AXXL','Vortex T-Shirt: Failed? (Red Adult XXL)',8)`)
    const before = (await db.query('SELECT * FROM store_product ORDER BY id')).rows
    await db.query('SAVEPOINT migration_check')
    await assert.rejects(db.query(sql), /Adult XXL already exists/)
    await db.query('ROLLBACK TO SAVEPOINT migration_check')
    assert.deepEqual((await db.query('SELECT * FROM store_product ORDER BY id')).rows, before)
    assert.equal((await db.query('SELECT count(*)::int AS n FROM store_action_audit')).rows[0].n, 1)
  })
})

test('unexpected source names and other facility identities are not silently rewritten', { skip: !connectionString }, async () => {
  await fixture(async db => {
    await db.query("UPDATE store_product SET name='Different shirt model' WHERE id=11")
    await db.query('SAVEPOINT migration_check')
    await assert.rejects(db.query(sql), /unexpected product name/)
    await db.query('ROLLBACK TO SAVEPOINT migration_check')
    const before = (await db.query('SELECT * FROM store_product ORDER BY id')).rows
    await db.query("UPDATE facility SET name='Another Facility' WHERE id=1")
    await db.query(sql)
    assert.deepEqual((await db.query('SELECT * FROM store_product ORDER BY id')).rows, before)
  })
})

test('source SKU absence is a no-op and the correction also works without the later audit table', { skip: !connectionString }, async () => {
  await fixture(async db => {
    await db.query('DROP TABLE store_action_audit')
    await db.query(sql)
    const rows = (await db.query('SELECT * FROM store_product ORDER BY id')).rows
    assert.equal(rows.find(row => row.id === '11').sku, 'VTX-TS-001-RED-AXXL')
    await db.query(sql)
    assert.deepEqual((await db.query('SELECT * FROM store_product ORDER BY id')).rows, rows)
  })
})
