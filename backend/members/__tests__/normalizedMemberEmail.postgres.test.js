import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import pg from 'pg'
import {validateRehearsalDatabaseUrl} from '../../newAdmin/migrationAudit.js'
const connectionString=process.env.NEW_ADMIN_TEST_DATABASE_URL
if(connectionString)validateRehearsalDatabaseUrl(connectionString,{nodeEnv:'development'})
test('database prevents normalized email duplicates across facilities and inactive profiles while allowing guardian-contact children',{skip:!connectionString},async()=>{
  const db=new pg.Client({connectionString});await db.connect()
  try {
    await db.query('BEGIN')
    await db.query('CREATE TEMP TABLE member(id bigint,facility_id bigint,email text,is_active boolean) ON COMMIT DROP')
    await db.query(await fs.readFile(new URL('../../migrations/896_normalized_member_contact_email.sql',import.meta.url),'utf8'))
    await db.query("INSERT INTO member VALUES(1,1,' Parent@Example.Test ',FALSE)")
    await db.query('SAVEPOINT conflict')
    await assert.rejects(()=>db.query("INSERT INTO member VALUES(2,2,'parent@example.test',TRUE)"),{code:'23505'})
    await db.query('ROLLBACK TO SAVEPOINT conflict')
    await db.query("INSERT INTO member VALUES(3,1,NULL,TRUE),(4,1,NULL,TRUE),(5,1,'',TRUE),(6,1,' ',TRUE)")
    assert.equal(Number((await db.query('SELECT count(*) FROM member')).rows[0].count),5)
  }finally{await db.query('ROLLBACK');await db.end()}
})
