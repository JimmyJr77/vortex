import { test, expect, type Page } from '@playwright/test'

const path = '/api/admin/new-admin/lead-mailbox'
const address = 'team@example.test'
const email = 'ellis@example.test'
const target = {kind:'member', id:12}
const contact = {...target, name:'Ellis Example', email}
const time = '2026-12-12T16:00:00.000Z'
const message = {id:3,direction:'incoming',status:'received',occurredAt:time,fromEmail:email,toEmail:address,
  subject:'Help enrolling',body:'Can we register for Tuesday? <img src=x onerror=alert(1)>',attachments:[{id:88,name:'availability.txt',type:'text/plain',size:6}]}
const baseTemplate = {id:-1,name:'Welcome',subject:'Welcome {{name}}',body:'Hi {{firstName}}, thank you for writing.',status:'approved',attachments:[],builtIn:true,version:1}
const firstThread = {id:21,contactEmail:email,subject:message.subject,updatedAt:time,unread:true,needsReply:true,reviewStatus:'linked',target,snippet:'Can we register?'}

async function mockMailbox(page: Page, options: {disconnected?: boolean; canManage?: boolean; triage?: boolean; unknownConsent?: boolean; retry?: boolean
  admin?: boolean; clientReady?: boolean; badDestination?: boolean; environment?: boolean} = {}) {
  const calls: Array<{path:string;body:Record<string,unknown>}> = []
  const reads: Array<{path:string;body:Record<string,unknown>}> = []
  const canManage = options.canManage !== false
  const thread = {...firstThread,reviewStatus:options.triage ? 'review' : 'linked'}
  const templates = [baseTemplate]
  let pref = options.unknownConsent ? 'unknown' : 'opted_in'
  let linked = !options.triage
  const settings = { configured:!options.disconnected, sendingEnabled:!options.disconnected, canTriage:!!options.triage, address,lastSyncAt:time,syncError:null }
  const connection = { canManage:!!options.admin && !options.environment, configured:settings.configured, clientReady:options.clientReady !== false,
    connected:settings.configured, address, label:'Vortex Leads',connectedAt:null,autoSync:false,sendingEnabled:settings.sendingEnabled,
    mode:options.environment ? 'environment' : settings.configured ? 'oauth' : 'none', redirectUri:'https://backend.example.test/api/lead-mailbox/google/callback' }
  const family = {kind:'family',id:41,name:'Example Family',status:'active',email,enrolled:false,childCount:0,memberCount:2}
  const emptyPage = {rows:[],total:0,totalPages:1,page:1,pageSize:25}
  await page.addInitScript(() => {
    localStorage.setItem('vortex_admin','true')
    localStorage.setItem('adminToken','local-test-mail')
    localStorage.setItem('vortex-admin-info',JSON.stringify({id:1,name:'Test Staff'}))
    localStorage.setItem('vortex_admin_portal','new-admin')
  })
  await page.route('**/api/**', async route => {
    const req = route.request(), url = new URL(req.url()), endpoint = url.pathname
    const recipients = [{...contact,preference:pref,eligible:pref==='opted_in' || (pref==='unknown' && endpoint.endsWith('/threads/21')),reason:pref==='opted_out'?'This address has opted out.':null}]
    const body = req.postData() ? req.postDataJSON() : {}
    let data: unknown = []
    if (req.method()!=='GET' && endpoint.startsWith(path)) {
      const history = req.method()==='PATCH' && body.seenThrough ? reads : calls
      history.push({path:endpoint,body})
    }
    if (endpoint==='/api/admin/access/me') data = {isMasterAdmin:false,permissions:['members.view','members.edit',...(canManage ? ['marketing.manage'] : []),
      ...(options.admin ? ['admin_access.manage'] : [])]}
    if (endpoint===path+'/connection') data=connection
    if (endpoint===path+'/authorize') data={url:options.badDestination ? 'https://elsewhere.example.test/' : 'https://accounts.google.com/o/oauth2/v2/auth?state=test'}
    if (endpoint===path+'/disconnect') {
      Object.assign(connection,{configured:false,connected:false,mode:'none',sendingEnabled:false})
      Object.assign(settings,{configured:false,sendingEnabled:false})
      data={disconnected:true,revoked:true}
    }
    if (endpoint==='/api/admin/new-admin/lead-pipeline') data = {rows:[],total:0,totalPages:1,page:1,pageSize:25,owners:[],sources:[],stages:[]}
    if (endpoint==='/api/admin/new-admin/crm') data = {...emptyPage,rows:[family],total:1}
    if (endpoint==='/api/admin/new-admin/crm/family/41') data = {person:family,children:[],people:[],inquiries:[],classes:emptyPage}
    if (endpoint==='/api/admin/new-admin/crm/family/41/communications') data = {email,preference:{status:pref,source:'staff',at:time},preferences:[],history:[]}
    if (endpoint===path+'/threads') {
      if (url.searchParams.get('kind')==='family' && url.searchParams.get('id')==='41') {
        recipients.push({...contact,id:19,name:'Lee Example',email:'lee@example.test',preference:'opted_out',eligible:false,reason:'This address has opted out.'})
      }
      const rows = (url.searchParams.get('folder')==='unmatched') !== linked ? [thread] : []
      data = {...settings,rows,page:1,pageSize:25,total:rows.length,recipients}
    }
    if (endpoint===path+'/threads/21') {
      if (req.method()==='PATCH') {
        if (body.action==='create_lead' || body.action==='link') {linked = true; thread.reviewStatus='linked'}
        if (body.unread!=null) thread.unread=body.unread
      }
      data = {thread, messages:[message], recipients:linked ? recipients : []}
    }
    if (endpoint===path+'/contacts') data = {rows:linked ? [contact] : []}
    if (endpoint===path+'/templates') {
      if (req.method()==='POST') {
        const draft = {...baseTemplate,...body,id:6,builtIn:false,status:'draft'}
        templates.push(draft)
        data = {template:draft}
      } else data = {canApprove:true,rows:templates}
    }
    if (endpoint===path+'/templates/6') {templates[1].status=body.status; data={template:templates[1]}}
    if (endpoint===path+'/send') {
      if (options.retry && calls.filter(call=>call.path===endpoint).length===1) return route.abort()
      data = {threadId:21,messageId:5,status:'sent'}
    }
    if (endpoint===path+'/attachments/88') return route.fulfill({contentType:'text/plain',body:'Monday'})
    if (endpoint==='/api/admin/new-admin/crm/member/12/communications') {
      if (req.method()==='PATCH') pref = body.status
      data={email, preference:{status:pref,source:'staff',at:time},preferences:[{status:pref,source:'staff',at:time}],history:[]}
    }
    await route.fulfill({json:{success:true,data}})
  })
  await page.goto('/')
  await page.getByRole('button',{name:'Open Leads',exact:true}).click()
  const tools = page.getByRole('group',{name:'Lead tools'})
  if (canManage) await tools.getByRole('button',{name:'Inbox',exact:true}).click()
  return {calls,reads,tools,mail:page.getByRole('region',{name:'Team mailbox'}),connection,settings}
}

test('a mailbox administrator connects the team account in an isolated Google tab, then explicitly confirms disconnect', async ({page,context})=>{
  await context.route('https://accounts.google.com/**',route=>route.fulfill({contentType:'text/html',body:'<title>Mock Google consent</title>'}))
  const {mail,calls,connection,settings}=await mockMailbox(page,{admin:true,disconnected:true})
  await expect(mail.getByText(/Sign in as/)).toContainText(address)
  const popupPromise=context.waitForEvent('page')
  await mail.getByRole('button',{name:'Connect Google account'}).click()
  const popup=await popupPromise
  await expect(popup).toHaveTitle('Mock Google consent')
  expect(await popup.evaluate(()=>window.opener===null)).toBe(true)
  expect(calls).toEqual([{path:path+'/authorize',body:{}}])
  Object.assign(connection,{mode:'oauth',connected:true,configured:true,sendingEnabled:false})
  Object.assign(settings,{configured:true})
  await popup.close()
  await page.bringToFront()
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await expect(mail.getByText('Gmail connected')).toBeVisible()
  await expect(mail.getByText(/Manual sync only/)).toContainText('Sending disabled')
  await expect(mail.getByRole('button',{name:'Sync mailbox'})).toBeVisible()
  const disconnect=mail.getByRole('button',{name:'Disconnect Gmail',exact:true})
  await disconnect.click()
  await mail.getByRole('button',{name:'Cancel'}).click()
  expect(calls).toHaveLength(1)
  await disconnect.click()
  await mail.getByRole('button',{name:'Confirm disconnect'}).click()
  await expect(mail.getByText(/Gmail disconnected/)).toBeVisible()
  await expect(mail.getByRole('button',{name:'Connect Google account'})).toBeVisible()
  await expect(mail.getByRole('button',{name:'Sync mailbox'})).toHaveCount(0)
  expect(calls[1]).toEqual({path:path+'/disconnect',body:{}})
})

test('only managers see setup instructions and unconfigured Google clients cannot start authorization', async ({page})=>{
  await page.setViewportSize({width:390,height:844})
  const {mail,calls,connection}=await mockMailbox(page,{admin:true,disconnected:true,clientReady:false})
  await mail.getByText('Google setup details').click()
  await expect(mail.getByText(connection.redirectUri)).toBeVisible()
  await expect(mail.getByRole('button',{name:'Connect Google account'})).toHaveCount(0)
  await expect(mail.locator('input[type=password]')).toHaveCount(0)
  connection.clientReady=true
  await mail.getByRole('button',{name:'Check connection'}).click()
  await expect(mail.getByRole('button',{name:'Connect Google account'})).toBeVisible()
  expect(calls).toHaveLength(0)
})

test('environment managed tokens cannot be changed through the portal', async ({page})=>{
  const {mail}=await mockMailbox(page,{admin:true,environment:true})
  await expect(mail.getByText(/Manage this connection in the server settings/)).toBeVisible()
  await expect(mail.getByRole('button',{name:/connect Gmail|Connect Google account/i})).toHaveCount(0)
})

test('the inbox rejects a non-Google authorization destination', async ({page,context})=>{
  const blocked:string[]=[]
  await context.route('https://elsewhere.example.test/**',route=>{blocked.push(route.request().url());return route.abort()})
  const {mail}=await mockMailbox(page,{admin:true,disconnected:true,badDestination:true})
  await mail.getByRole('button',{name:'Connect Google account'}).click()
  await expect(mail.getByRole('alert')).toContainText('Unable to open Google authorization')
  expect(blocked).toHaveLength(0)
})

test('team conversation supports safe attachment transfer, an explicit review and one threaded reply', async ({page})=>{
  const {mail,calls,reads} = await mockMailbox(page)
  await mail.getByRole('button',{name:/Help enrolling/}).click()
  await expect(mail.getByText(/<img src=x/)).toBeVisible()
  await expect(mail.getByRole('button',{name:'Mark unread'})).toBeVisible()
  expect(reads).toEqual([{path:path+'/threads/21',body:{unread:false,seenThrough:time}}])
  await expect(mail.locator('img')).toHaveCount(0)
  const download = page.waitForEvent('download')
  await mail.getByRole('button',{name:/availability.txt/}).click()
  expect((await download).suggestedFilename()).toBe('availability.txt')
  await mail.getByRole('button',{name:'Reply',exact:true}).click()
  await mail.getByLabel('Approved template').selectOption('-1')
  await expect(mail.getByLabel('Subject')).toHaveValue('Help enrolling')
  await expect(mail.getByRole('textbox',{name:'Message',exact:true})).toHaveValue('Hi Ellis, thank you for writing.')
  await mail.getByLabel('Attach files').setInputFiles({name:'class.txt',mimeType:'text/plain',buffer:Buffer.from('Tuesday')})
  await mail.getByRole('button',{name:'Review email'}).click()
  expect(calls).toHaveLength(0)
  await mail.getByRole('button',{name:'Send email'}).click()
  await expect(mail.getByText('Email sent from the team mailbox.')).toBeVisible()
  expect(calls).toEqual([{path:path+'/send',body:{target,email,requestId:expect.any(String),threadId:21,templateId:-1,
    body:'Hi Ellis, thank you for writing.',subject:'Help enrolling',attachments:[{name:'class.txt',type:'text/plain',base64:Buffer.from('Tuesday').toString('base64')}]}}])
})

test('preferences persist across the inbox, reply and new message', async ({page})=>{
  const {mail,calls} = await mockMailbox(page)
  await mail.getByRole('button',{name:/Help enrolling/}).click()
  await mail.getByRole('button',{name:'Email preferences'}).click()
  await mail.getByRole('button',{name:'Record opt-out'}).click()
  await mail.getByLabel(/How did the recipient/).fill('Requested by phone')
  await mail.getByRole('button',{name:'Save preference'}).click()
  await expect(mail.getByText('Ellis Example · Opted out')).toBeVisible()
  await mail.getByRole('button',{name:'Reply',exact:true}).click()
  await expect(mail.getByText('This address has opted out.')).toBeVisible()
  await mail.getByLabel('Message',{exact:true}).fill('Test reply')
  await mail.getByRole('button',{name:'Review email'}).click()
  await expect(mail.getByRole('button',{name:'Send email'})).toBeDisabled()
  await mail.getByRole('button',{name:'Cancel'}).click()
  await mail.getByRole('button',{name:'Compose'}).click()
  await mail.getByLabel('Find a contact').fill(email)
  await mail.getByRole('button',{name:/Ellis Example/}).click()
  await expect(mail.getByText('This address has opted out.')).toBeVisible()
  expect(calls).toHaveLength(0)
})

test('a personal reply with unknown consent omits templates and reuses its request ID after a lost response', async ({page})=>{
  const {mail,calls} = await mockMailbox(page,{unknownConsent:true,retry:true})
  await mail.getByRole('button',{name:/Help enrolling/}).click()
  await mail.getByRole('button',{name:'Reply',exact:true}).click()
  await expect(mail.getByText(/Reply only to the question/)).toBeVisible()
  await expect(mail.getByLabel('Approved template')).toHaveCount(0)
  await mail.getByRole('textbox',{name:'Message',exact:true}).fill('We can check the class for you.')
  await mail.getByRole('button',{name:'Review email'}).click()
  await mail.getByRole('button',{name:'Send email'}).click()
  await expect(mail.getByRole('alert')).toBeVisible()
  await mail.getByRole('button',{name:'Retry same request'}).click()
  await expect(mail.getByText('Email sent from the team mailbox.')).toBeVisible()
  expect(calls).toHaveLength(2)
  expect(calls[0].body.requestId).toBeTruthy()
  expect(calls[0]).toEqual(calls[1])
  expect(calls[0].body).not.toHaveProperty('templateId')
})

test('a disconnected mailbox allows previews and draft approval without sending', async ({page})=>{
  await page.setViewportSize({width:390,height:844})
  const {mail,calls,tools} = await mockMailbox(page,{disconnected:true})
  await expect(mail.getByText(/mailbox is disconnected/)).toBeVisible()
  await expect(mail.getByRole('region',{name:'Gmail connection'})).toHaveCount(0)
  await tools.getByRole('button',{name:'Email templates'}).click()
  await page.getByRole('button',{name:'New version'}).click()
  await page.getByLabel('Template name').fill('New welcome')
  await page.getByRole('button',{name:'Save draft'}).click()
  await page.getByRole('button',{name:'Approve version'}).click()
  await expect(page.getByText('Version approved for team use.')).toBeVisible()
  await tools.getByRole('button',{name:'Inbox',exact:true}).click()
  await mail.getByRole('button',{name:'Compose'}).click()
  await mail.getByLabel('Find a contact').fill('Ellis')
  await mail.getByRole('button',{name:/Ellis Example/}).click()
  await mail.getByLabel('Approved template').selectOption('6')
  await expect(mail.getByLabel('Subject')).toHaveValue('Welcome Ellis Example')
  await mail.getByLabel('Attach files').setInputFiles({name:'sheet.csv',mimeType:'text/csv',buffer:Buffer.from('a,b')})
  await expect(mail.getByRole('alert')).toContainText('nonempty PDF')
  await mail.getByRole('button',{name:'Review email'}).click()
  await expect(mail.getByRole('button',{name:'Send email'})).toBeDisabled()
  expect(calls.map(item=>item.path)).toEqual([path+'/templates',path+'/templates/6'])
})

test('reviewing an unfamiliar sender requires an adult confirmation', async ({page})=>{
  const {mail,calls} = await mockMailbox(page,{triage:true})
  await mail.getByRole('button',{name:'Needs review'}).click()
  await mail.getByRole('button',{name:/Help enrolling/}).click()
  await mail.getByRole('button',{name:'New inquiry'}).click()
  await mail.getByLabel('First name').fill('Taylor')
  await mail.getByLabel('Last name').fill('Example')
  const save=mail.getByRole('button',{name:'Create lead from inquiry'})
  await expect(save).toBeDisabled()
  await mail.getByRole('checkbox',{name:/I verified/}).check()
  await save.click()
  await expect(mail.getByText('Conversation linked.')).toBeVisible()
  expect(calls[0].body).toEqual({action:'create_lead',firstName:'Taylor',lastName:'Example',adultConfirmed:true})
})

test('email tools remain hidden without marketing permission', async ({page})=>{
  const {tools} = await mockMailbox(page,{canManage:false})
  await expect(tools).toBeVisible()
  await expect(tools.getByRole('button',{name:'Inbox'})).toHaveCount(0)
  await expect(tools.getByRole('button',{name:'Email templates'})).toHaveCount(0)
})

test('the CRM family panel shares conversations while keeping adult addresses and preferences separate', async ({page})=>{
  const {calls} = await mockMailbox(page)
  await page.getByRole('navigation',{name:'Admin sections'}).getByRole('button',{name:'CRM',exact:true}).click()
  await page.getByRole('button',{name:'Example Family',exact:true}).click()
  const dialog = page.getByRole('dialog',{name:'Example Family'})
  await dialog.getByRole('button',{name:'Team email',exact:true}).click()
  const mail = dialog.getByRole('region',{name:'Team mailbox'})
  await expect(mail.getByText('Ellis Example · Opted in')).toBeVisible()
  await expect(mail.getByText('Lee Example · Opted out')).toBeVisible()
  await expect(mail.getByRole('button',{name:/Help enrolling/})).toBeVisible()
  await mail.getByRole('button',{name:'Compose'}).click()
  await mail.getByRole('combobox',{name:'Choose the adult recipient'}).selectOption({label:'Lee Example · lee@example.test'})
  await expect(mail.getByText('This address has opted out.')).toBeVisible()
  await expect(mail.getByText(email,{exact:true})).toHaveCount(0)
  expect(calls).toHaveLength(0)
})
