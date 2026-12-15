import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import pg from 'pg'
import { validateRehearsalDatabaseUrl } from '../migrationAudit.js'
import { activeMailbox, authorizeMailbox, connectionStatus, disconnectMailbox, finishMailboxAuthorization,
  lockSendGrant, mailboxCredential, registerMailboxOAuthCallback } from '../leadMailboxOAuth.js'

const connectionString=process.env.NEW_ADMIN_TEST_DATABASE_URL
if (connectionString) validateRehearsalDatabaseUrl(connectionString,{nodeEnv:'development'})
const actor={facilityId:1,userId:5,canTriage:true}
const env={LEAD_MAIL_CLIENT_ID:'web.apps.googleusercontent.com',LEAD_MAIL_CLIENT_SECRET:'fixture-secret',
  JWT_SECRET:randomUUID(),LEAD_MAIL_AUTO_SYNC:'true',LEAD_MAIL_SEND_ENABLED:'true'}
const scope='https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send'
const grant={account:'team@vortexathletics.com',label:{id:'Label_1',name:'Vortex Leads',type:'user'},
  refresh:'synthetic-refresh-'+randomUUID(),scope}
const hash=value=>createHash('sha256').update(value).digest('base64url')

test('only an authorized administrator of the bound facility can request Google consent',async()=>{
  for (const invalid of [{...actor,facilityId:2},{...actor,canTriage:false}]) {
    await assert.rejects(authorizeMailbox(null,invalid,env),{statusCode:403})
    await assert.rejects(disconnectMailbox(null,invalid,{env}),{statusCode:403})
  }
  for (const missing of ['JWT_SECRET','LEAD_MAIL_CLIENT_ID','LEAD_MAIL_CLIENT_SECRET']) {
    const config={...env,[missing]:''}
    assert.equal((await connectionStatus(null,actor,config)).clientReady,false)
    await assert.rejects(authorizeMailbox(null,actor,config),{statusCode:409})
  }
  const legacy={...env,LEAD_MAIL_REFRESH_TOKEN:'synthetic',LEAD_MAIL_LABEL_ID:'Label_22',LEAD_MAIL_FACILITY_ID:1}
  const status=await connectionStatus(null,actor,legacy)
  assert.equal(status.mode,'environment')
  assert.equal(status.canManage,false)
  await assert.rejects(disconnectMailbox(null,actor,{env:legacy}),{statusCode:403})
  assert.equal(await finishMailboxAuthorization(null,{state:['unexpected']},{env}),'expired')
})

test('the public callback discards provider details and sends the browser to a clean URL',async()=>{
  const handlers={}
  registerMailboxOAuthCallback({get:(path,fn)=>{handlers[path]=fn}},null)
  const header={}
  const res={set:h=>Object.assign(header,h),redirect:(status,url)=>{assert.equal(status,303);assert.equal(url,'/api/lead-mailbox/google/result/expired')}}
  await handlers['/api/lead-mailbox/google/callback']({query:{code:'do-not-echo',state:'bad'}},res)
  assert.equal(header['Referrer-Policy'],'no-referrer')
  assert.equal(header['Cache-Control'],'no-store')
  let html
  res.type=()=>({send:value=>{html=value}})
  handlers['/api/lead-mailbox/google/result/:outcome']({params:{outcome:'<script>unsafe</script>'}},res)
  assert.doesNotMatch(html,/unsafe|do-not-echo/)
  assert.match(html,/could not be completed/)
})

test('Google offline mailbox grant is short-lived, single-use, encrypted, scoped and revocable',
  {skip:!connectionString},async()=>{
    const client=new pg.Client({connectionString})
    await client.connect()
    const db={query:(s,params)=>client.query(({BEGIN:'SAVEPOINT nested',COMMIT:'RELEASE SAVEPOINT nested',ROLLBACK:'ROLLBACK TO nested'})[s] || s,params),
      release(){}}
    const pool={connect:async()=>db,query:db.query}
    const one=async(sql,params)=>(await client.query(sql,params)).rows[0]
    const schema='oauth_'+randomUUID().replaceAll('-','')
    try {
      await client.query('BEGIN')
      await client.query(`CREATE SCHEMA ${schema}; SET LOCAL search_path=${schema};
        CREATE TABLE facility(id bigint PRIMARY KEY);
        CREATE TABLE app_user(id bigint PRIMARY KEY, active boolean);
        INSERT INTO facility VALUES(1),(2);
        INSERT INTO app_user VALUES(5,true);
        CREATE VIEW v_app_user_access_context AS SELECT id AS user_id,1 AS facility_id,id AS owner_user_id,
          NULL AS email,NULL AS full_name,NULL AS phone,NULL AS username,NULL AS primary_storage_role,
          ARRAY[]::text[] AS storage_roles,ARRAY[]::text[] AS staff_roles,active AS is_active,true AS staff_access_active,
          false AS member_portal_access_active,true AS is_owner,NULL AS member_id,NULL AS family_id,NULL AS member_portal_status,
          true AS can_access_admin_portal,false AS can_access_coach_portal,false AS can_access_member_portal FROM app_user`)
      const sql=await readFile(new URL('../../migrations/900_lead_mail_oauth.sql',import.meta.url),'utf8')
      await client.query(sql)
      await client.query(sql)
      const status=()=>connectionStatus(db,actor,env)
      const start=async()=>{
        const {url}=await authorizeMailbox(pool,actor,env)
        const {origin,searchParams:params}=new URL(url)
        assert.equal(origin,'https://accounts.google.com')
        assert.equal(params.get('redirect_uri'),'https://vortex-backend-qybl.onrender.com/api/lead-mailbox/google/callback')
        assert.equal(params.get('login_hint'),grant.account)
        assert.equal(params.get('access_type'),'offline')
        assert.equal(params.get('scope'),scope)
        assert.equal(params.get('code_challenge_method'),'S256')
        assert.doesNotMatch(url,/fixture-secret|synthetic-refresh/)
        const state=params.get('state')
        const row=await one('SELECT * FROM lead_mail_oauth_state')
        assert.equal(row.state_hash,hash(state))
        assert.ok(!JSON.stringify(row).includes(state))
        return {state,code:'synthetic-code',challenge:params.get('code_challenge')}
      }
      let calls=0
      const complete=async(query,changes={},config=env)=>finishMailboxAuthorization(pool,query,{env:config,
        exchange:async(_,code,verifier)=>{
          calls++
          assert.equal(hash(verifier),query.challenge)
          assert.equal(code,query.code)
          return {...grant,...changes}
        }})
      assert.equal((await status()).connected,false)
      const first=await start()
      const second=await start()
      assert.equal(await complete(first),'expired')
      assert.equal(await complete({...second,error:'access_denied'}),'denied')
      assert.equal(await complete(second),'expired')
      const expiring=await start()
      await db.query("UPDATE lead_mail_oauth_state SET expires_at=now()-interval '1 hour'")
      assert.equal(await complete(expiring),'expired')
      const switched=await start()
      assert.equal(await complete(switched,{},{...env,LEAD_MAIL_CLIENT_ID:'switched'}),'expired')
      await db.query('UPDATE app_user SET active=false')
      assert.equal(await complete(switched),'expired')
      await db.query('UPDATE app_user SET active=true')
      assert.equal(calls,0)
      assert.equal(await complete(await start(),{account:'other@example.test'}),'account')
      assert.equal(await complete(await start(),{label:{...grant.label,name:'Wrong'}}),'label')
      assert.equal(await complete(await start(),{scope:scope.split(' ')[0]}),'permissions')
      assert.equal(await complete(await start(),{refresh:null}),'permissions')
      assert.equal((await status()).connected,false)
      const query=await start()
      assert.equal(await complete(query),'connected')
      assert.equal(await complete(query),'expired')
      const ready=await status()
      assert.equal(ready.mode,'oauth')
      assert.ok(ready.connected && ready.autoSync && ready.clientReady)
      assert.equal(ready.label,'Vortex Leads')
      assert.doesNotMatch(JSON.stringify(ready),/fixture-secret|synthetic-refresh|grantId|JWT_SECRET/)
      const stored=await one('SELECT * FROM lead_mail_oauth_grant')
      assert.ok(!stored.token_ciphertext.includes(Buffer.from(grant.refresh)))
      const options=await activeMailbox(db,1,env)
      assert.equal(await mailboxCredential(db,options,env),grant.refresh)
      await assert.rejects(mailboxCredential(db,options,{...env,JWT_SECRET:randomUUID()}))
      assert.equal((await activeMailbox(db,2,env)).configured,false)
      await lockSendGrant(db,options)
      const pending=await start()
      const disconnect=await disconnectMailbox(pool,actor,{env,revoke:async token=>token===grant.refresh})
      assert.deepEqual(disconnect,{disconnected:true,revoked:true})
      assert.equal(await complete(pending),'expired')
      assert.equal((await status()).connected,false)
      await assert.rejects(lockSendGrant(db,options),{statusCode:409})
      await assert.rejects(mailboxCredential(db,options,env),{statusCode:409})
      assert.equal(await complete(await start()),'connected')
      const offline=await disconnectMailbox(pool,actor,{env,revoke:async()=>{throw new Error('provider unavailable')}})
      assert.deepEqual(offline,{disconnected:true,revoked:false})
      assert.equal((await status()).connected,false)
      assert.equal((await one("SELECT count(*)::int AS count FROM lead_mail_oauth_activity WHERE action='disconnected'")).count,2)
    } finally { await client.query('ROLLBACK');await client.end() }
  })
