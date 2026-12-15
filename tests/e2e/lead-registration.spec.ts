import {expect,test} from '@playwright/test'

test('staff invite a lead to a trial before the parent chooses a class date', async ({ page }) => {
  let submitted: Record<string, unknown> | null = null
  let invitation: Record<string, unknown> | null = null
  await page.addInitScript(() => { localStorage.setItem('vortex_admin', 'true'); localStorage.setItem('adminToken', 'fixture'); localStorage.setItem('vortex-admin-info', JSON.stringify({ id: 1, isMaster: false })); localStorage.setItem('vortex_admin_portal', 'new-admin') })
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname
    let data: unknown = []
    if (path.endsWith('/new-admin/families')) data = { rows: [], total: 0, page: 1, pageSize: 25, totalPages: 1 }
    if (path === '/api/admin/access/me') data = { isMasterAdmin: false, permissions: ['members.view', 'members.edit'], roles: ['ADMIN'], user: { id: 1 } }
    if (path.endsWith('/leads')) data = { rows: [{ id: 7, firstName: 'Jordan', lastName: 'Rivera', email: 'parent@example.test', status: 'new', contacted: false, followUp: false, invitation, inquiry: { campers: [{ firstName: 'Casey', lastName: 'Rivera', dateOfBirth: '2016-01-01' }, { firstName: 'Alex', lastName: 'Rivera', dateOfBirth: '2018-01-01' }] } }], total: 1, page: 1, pageSize: 25, totalPages: 1 }
    if (path.endsWith('/7/trial')) {
      submitted = route.request().postDataJSON()
      invitation = { id: 8, purpose: 'trial', status: 'sent', username: 'jordanr', email: 'parent@example.test', expiresAt: '2099-12-01', children: submitted!.children, selections: [] }
      data = invitation
    }
    if (path.endsWith('/lead-registration/8')) data = invitation
    await route.fulfill({ json: { success: true, data } })
  })
  await page.goto('/')
  await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button', { name: 'CRM', exact: true }).click()
  await page.getByRole('group', { name: 'CRM views' }).getByRole('button', { name: 'Leads', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Convert', exact: true })).toBeVisible()
  await page.getByRole('button', { name: /^Free trial$/i }).click()
  const dialog = page.getByRole('dialog', { name: 'Trial · Jordan Rivera' })
  await expect(dialog).toContainText('sign the required waivers, then choose from available free trial dates')
  await expect(dialog.getByRole('combobox', { name: 'Class', exact: true })).toHaveCount(0)
  await dialog.getByLabel('Child 1 last name').clear()
  await dialog.getByLabel('Child 1 birthday').clear()
  await dialog.getByLabel('Days to finish registration').clear()
  await dialog.getByLabel('Instructions for the parent').fill('Complete setup, then choose your free trial.')
  await dialog.getByRole('button', { name: 'Send trial invitation', exact: true }).click()
  await expect(dialog.getByRole('heading', { name: 'Trial invitation sent' })).toBeVisible()
  expect(submitted).toMatchObject({ mode: 'trial', children: [{ firstName: 'Casey', lastName: '', dateOfBirth: '' }, { firstName: 'Alex' }], selections: [], holdDays: 7 })
  await dialog.getByRole('button', { name: 'Done', exact: true }).click()
  await page.getByRole('button', { name: /^Free trial$/i }).click()
  await expect(page.getByRole('heading', { name: 'Trial invitation sent' })).toBeVisible()
  await dialog.getByRole('button', { name: 'Done', exact: true }).click()
  await page.getByRole('button', { name: 'Convert', exact: true }).click()
  const conversion = page.getByRole('dialog', { name: 'Convert Jordan Rivera', exact: true })
  await expect(conversion.getByRole('combobox', { name: 'Conversion', exact: true })).toHaveValue('invite')
  await expect(conversion.getByRole('heading', { name: 'Trial invitation sent' })).toHaveCount(0)
})

test('free trial dates and classes stay aligned with each child in Leads', async ({ page }) => {
  await page.addInitScript(() => { localStorage.setItem('vortex_admin', 'true'); localStorage.setItem('adminToken', 'fixture'); localStorage.setItem('vortex-admin-info', JSON.stringify({ id: 1, isMaster: false })); localStorage.setItem('vortex_admin_portal', 'new-admin') })
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname
    let data: unknown = []
    if (path === '/api/admin/access/me') data = { isMasterAdmin: false, permissions: ['members.view', 'members.edit'], roles: ['ADMIN'], user: { id: 1 } }
    if (path.endsWith('/new-admin/families')) data = { rows: [], total: 0, page: 1, pageSize: 25, totalPages: 1 }
    if (path.endsWith('/leads')) data = { rows: [{ id: 7, firstName: 'Jordan', lastName: 'Rivera', email: 'parent@example.test', status: 'qualified', contacted: true, followUp: false, inquiry: { campers: [{ memberId: 10, firstName: 'Casey', lastName: 'Rivera' }, { memberId: 11, firstName: 'Alex', lastName: 'Rivera' }] }, freeTrials: [{ id: 1, memberId: 10, childName: 'Casey Rivera', childIndex: 0, date: '2026-11-26', className: 'Gymnastics Foundations', status: 'attended' }, { id: 2, memberId: 11, childName: 'Alex Rivera', childIndex: 1, date: '2026-11-27', className: 'Fit & Flip', status: 'confirmed' }] }], total: 1, page: 1, pageSize: 25, totalPages: 1 }
    await route.fulfill({ json: { success: true, data } })
  })
  await page.goto('/')
  await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button', { name: 'CRM', exact: true }).click()
  await page.getByRole('group', { name: 'CRM views' }).getByRole('button', { name: 'Leads', exact: true }).click()
  await expect(page.getByRole('columnheader', { name: 'Date of free trial', exact: true })).toBeVisible()
  const headers = await page.getByRole('columnheader').allTextContents()
  expect(headers[headers.indexOf('Kid details') + 1]).toBe('Date of inquiry')
  expect(headers[headers.indexOf('Date of inquiry') + 1]).toBe('Last contacted')
  expect(headers[headers.indexOf('Last contacted') + 1]).toBe('Date of free trial')
  const casey = page.getByRole('row').filter({ hasText: 'Casey Rivera' })
  await expect(casey).toContainText('Nov 26, 2026')
  await expect(casey).toContainText('Gymnastics Foundations')
  await expect(casey).toContainText('Participated')
  await expect(casey).not.toContainText('Fit & Flip')
  const alex = page.getByRole('row').filter({ hasText: 'Alex Rivera' })
  await expect(alex).toContainText('Nov 27, 2026')
  await expect(alex).toContainText('Fit & Flip')
  await expect(alex).toContainText('Scheduled')
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('staff edit a sent registration invitation, preserve drafts on errors, and retry updated email delivery', async ({ page }) => {
  const updates: Record<string, unknown>[] = []
  let rejectEdit = true
  let sends = 0
  let invitation = {
    id: 8, status: 'sent', username: 'jordanr', email: 'parent@example.test', expiresAt: '2099-12-01', revision: 0,
    guardian: { firstName: 'Jordan', lastName: 'Rivera', email: 'parent@example.test', phone: '202-555-0101' },
    children: [{ firstName: 'Casey', lastName: 'Rivera', dateOfBirth: '2016-01-01', gender: 'female' }],
    instructions: 'Original instructions',
    selections: [{ kind: 'reserved', childIndex: 0, programsId: 1, classEventId: 2, timeSlotId: 3, slotGroupId: 4,
      enrollmentStartDate: '2027-01-01', label: 'Gymnastics / Foundations', childName: 'Casey' }],
  }
  await page.addInitScript(() => { localStorage.setItem('vortex_admin', 'true'); localStorage.setItem('adminToken', 'fixture'); localStorage.setItem('vortex-admin-info', JSON.stringify({ id: 1, isMaster: false })); localStorage.setItem('vortex_admin_portal', 'new-admin') })
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname
    let data: unknown = []
    if (path === '/api/admin/access/me') data = { isMasterAdmin: false, permissions: ['members.view', 'members.edit', 'scheduling.manage'], roles: ['ADMIN'], user: { id: 1 } }
    if (path.endsWith('/new-admin/families')) data = { rows: [], total: 0, page: 1, pageSize: 25, totalPages: 1 }
    if (path.endsWith('/leads')) data = { rows: [{ id: 7, firstName: 'Jordan', lastName: 'Rivera', email: invitation.email, status: 'qualified', contacted: true, followUp: false, invitation: { id: 8, status: invitation.status }, inquiry: { campers: [] } }], total: 1, page: 1, pageSize: 25, totalPages: 1 }
    if (path.endsWith('/lead-registration/catalog')) data = [
      { programs_id: 1, program_name: 'Gymnastics', class_id: 2, class_name: 'Foundations', form_id: 4, slot_id: 3, group_id: 4, day_of_week: 1, start_time: '16:00', end_time: '17:00', max_participants: 1, occupied: 1 },
      { programs_id: 1, program_name: 'Gymnastics', class_id: 5, class_name: 'Intermediate', form_id: 6, slot_id: 7, group_id: 8, day_of_week: 2, start_time: '17:00', end_time: '18:00', max_participants: 10, occupied: 3 },
    ]
    if (path.endsWith('/lead-registration/8')) {
      if (route.request().method() === 'PATCH') {
        const body = route.request().postDataJSON()
        updates.push(body)
        if (rejectEdit) { rejectEdit = false; return route.fulfill({ status: 409, json: { success: false, message: 'That class just filled. Choose another time.' } }) }
        invitation = { ...invitation, ...body, email: body.guardian.email, revision: 1, status: 'failed', selections: body.selections.map((item: object) => ({ ...item, label: 'Gymnastics / Intermediate', childName: 'Casey Updated' })) }
      }
      data = invitation
    }
    if (path.endsWith('/lead-registration/8/send')) { sends++; invitation.status = 'sent'; data = invitation }
    await route.fulfill({ json: { success: true, data } })
  })
  await page.goto('/')
  await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button', { name: 'CRM', exact: true }).click()
  await page.getByRole('group', { name: 'CRM views' }).getByRole('button', { name: 'Leads', exact: true }).click()
  await page.getByRole('button', { name: 'Convert', exact: true }).click()
  let dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: 'Registration email sent' })).toBeVisible()
  await dialog.getByRole('button', { name: 'Edit', exact: true }).click()
  await expect(dialog.getByLabel('Child 1 first name')).toHaveValue('Casey')
  await expect(dialog.getByLabel('Instructions for the parent')).toHaveValue('Original instructions')
  await expect(dialog.getByRole('combobox', { name: 'Class time', exact: true })).toHaveValue('3')
  await expect(dialog.getByRole('combobox', { name: 'Class time', exact: true }).locator('option[value="3"]')).toBeEnabled()
  await dialog.getByLabel('Instructions for the parent').fill('Discard this edit')
  await dialog.getByRole('button', { name: 'Cancel edit', exact: true }).click()
  expect(updates).toHaveLength(0)
  await dialog.getByRole('button', { name: 'Edit', exact: true }).click()
  await expect(dialog.getByLabel('Instructions for the parent')).toHaveValue('Original instructions')
  await dialog.getByLabel('Contact first name').fill('Jordan Updated')
  await dialog.getByLabel('Contact email').fill('updated@example.test')
  await dialog.getByLabel('Child 1 first name').fill('Casey Updated')
  await dialog.getByRole('combobox', { name: 'Class', exact: true }).selectOption('5')
  await dialog.getByRole('combobox', { name: 'Class time', exact: true }).selectOption('7')
  await dialog.getByLabel('Enrollment start date').fill('2027-02-01')
  await dialog.getByLabel('Instructions for the parent').fill('Please review your updated class.')
  await dialog.getByLabel('Days to finish registration').fill('14')
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await dialog.getByRole('button', { name: 'Send updated registration request' }).click()
  await expect(dialog.getByRole('alert')).toContainText('That class just filled')
  await expect(dialog.getByLabel('Contact email')).toHaveValue('updated@example.test')
  await expect(dialog.getByRole('combobox', { name: 'Class', exact: true })).toHaveValue('5')
  await dialog.getByRole('button', { name: 'Send updated registration request' }).click()
  await expect(dialog.getByRole('heading', { name: 'Invitation saved — email not sent' })).toBeVisible()
  await expect(dialog).toContainText('Gymnastics / Intermediate')
  expect(updates).toHaveLength(2)
  expect(updates[1]).toMatchObject({ revision: 0, holdDays: 14, guardian: { firstName: 'Jordan Updated', email: 'updated@example.test' }, children: [{ firstName: 'Casey Updated' }],
    selections: [{ kind: 'reserved', childIndex: 0, programsId: 1, classEventId: 5, timeSlotId: 7, enrollmentStartDate: '2027-02-01' }], instructions: 'Please review your updated class.' })
  await dialog.getByRole('button', { name: 'Retry sending email' }).click()
  await expect(dialog).toBeHidden()
  expect(sends).toBe(1)
  await page.getByRole('button', { name: 'Convert', exact: true }).click()
  dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Edit', exact: true }).click()
  await expect(dialog.getByLabel('Child 1 first name')).toHaveValue('Casey Updated')
  await expect(dialog.getByRole('combobox', { name: 'Class', exact: true })).toHaveValue('5')
  await expect(dialog.getByLabel('Contact email')).toHaveValue('updated@example.test')
  await dialog.getByRole('button', { name: 'Cancel edit', exact: true }).click()
  await dialog.getByRole('button', { name: 'Done', exact: true }).click()
  invitation.status = 'completed'
  await page.getByRole('button', { name: 'Convert', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Account setup completed' })).toBeVisible()
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0)
})

for (const scenario of ['original', 'removed', 'added-and-reassigned'] as const) {
const removeSuggested = scenario === 'removed'
const editEnrollments = scenario === 'added-and-reassigned'
test(`invited parent completes registration with ${editEnrollments ? 'additional classes and a reassigned family member' : `${scenario} coach suggestions`}`,async({page})=>{
  let completion:Record<string,unknown>|null=null
  const memberLogins: unknown[] = []
  const waivers=[{id:1,name:'Test waiver',body:'Fixture waiver',version:'1',is_required:true}]
  const pendingEnrollments=[
    {memberId:9,programsId:1,classEventId:2,formId:3,slotGroupId:4,timeSlotId:5,classLabel:'Gymnastics Basics',enrollmentStartDate:'2027-01-12'},
    {memberId:editEnrollments ? 9 : 10,programsId:1,classEventId:6,formId:7,slotGroupId:8,timeSlotId:9,classLabel:'Foundations',enrollmentStartDate:'2027-01-10'},
    ...(editEnrollments ? [{memberId:10,programsId:11,classEventId:12,formId:13,slotGroupId:14,timeSlotId:15,classLabel:'Trampoline Basics',enrollmentStartDate:'2027-01-15'}] : []),
  ]
  const result={payerMemberId:9,memberIds:[9,10],pendingEnrollments: removeSuggested ? pendingEnrollments.slice(1) : pendingEnrollments,enrollmentsPrepared:true}
  await page.addInitScript(()=>{localStorage.setItem('vortex_admin','true');localStorage.setItem('adminToken','fixture');localStorage.setItem('vortex-admin-info',JSON.stringify({id:1,isMaster:false}));localStorage.setItem('vortex_admin_portal','new-admin')})
  await page.route('**/?enrollment=checkout',route=>route.fulfill({contentType:'text/html',body:'<h1>Member checkout</h1>'}))
  await page.route('**/api/**',async route=>{
    const path=new URL(route.request().url()).pathname
    let data:unknown=[]
    if(path.endsWith('/new-admin/families')) data={rows:[],total:0,page:1,pageSize:25,totalPages:1}
    if(path.endsWith('/lead/8/session')) data={
      session:'proof',username:'jordanr',guardian:{firstName:'Jordan',lastName:'Rivera',email:'parent@example.test',phone:'2025550101'},children:[{firstName:'Casey'}],waivers,
      completed:Boolean(completion),result:completion ? result : undefined,instructions:'Welcome to your classes.',expiresAt:'2026-12-01',
      selections:[
        {kind:'program',programsId:1,label:'Gymnastics',childIndex:null},
        {kind:'reserved',programsId:1,classEventId:6,schedulingFormId:7,slotGroupId:8,timeSlotId:9,childIndex:0,label:'Gymnastics / Foundations · Monday 16:00–17:00',scheduleLabel:'Monday 16:00–17:00',enrollmentStartDate:'2027-01-10'},
      ],
    }
    if(path.endsWith('/catalog/programs')) data=[{id:1,name:'Gymnastics'},{id:11,name:'Trampoline'}]
    if(path.endsWith('/catalog/programs/11/classes')) data=[{id:12,name:'Trampoline Basics',schedulingFormId:13}]
    if(path.endsWith('/catalog/classes/12/offerings')) data={formId:13,offerings:[],scheduleOptions:[{slotGroupId:14,timeSlotId:15,scheduleLabel:'Friday 16:00–17:00'}]}
    if(path.endsWith('/catalog/programs/1/classes')) data=[{id:2,name:'Gymnastics Basics',schedulingFormId:3}]
    if(path.endsWith('/catalog/classes/2/offerings')) data={formId:3,offerings:[],scheduleOptions:[{slotGroupId:4,timeSlotId:5,scheduleLabel:'Thursday 16:00–17:00'}]}
    if(path.endsWith('/lead/8/complete')) {completion=route.request().postDataJSON();data=result}
    if(path==='/api/members/login') {
      const credentials = route.request().postDataJSON()
      memberLogins.push(credentials)
      if (credentials.emailOrUsername !== 'jordan' || credentials.password !== 'NewPassword123!') {
        return route.fulfill({status:401,json:{success:false,message:'Invalid login or password.'}})
      }
      return route.fulfill({json:{success:true,token:'new-member-token',member:{id:9,firstName:'Jordan',lastName:'Rivera',availablePortals:['member']}}})
    }
    await route.fulfill({json:{success:true,data}})
  })
  await page.goto('/signup/lead?invite=8&token=fixture-token&selection=1')
  await page.getByLabel('Username',{exact:true}).fill('jordanr')
  await page.getByLabel('Password',{exact:true}).fill('Temporary123')
  await page.getByRole('button',{name:'Sign in to finish registration'}).click()
  await expect(page.getByPlaceholder('First name *',{exact:true})).toHaveValue('Jordan')
  await page.getByPlaceholder('Street address *').fill('100 Test Street')
  await page.getByPlaceholder('City *').fill('Albany')
  await page.locator('select').filter({has:page.locator('option[value="NY"]')}).selectOption('NY')
  await page.getByPlaceholder('ZIP *').fill('12207')
  const birthday=page.getByRole('textbox',{name:'Date of Birth',exact:true})
  await birthday.click()
  await birthday.pressSequentially('01/01/1988')
  await expect(birthday).toHaveValue('01/01/1988')
  await birthday.fill('01011988')
  await birthday.press('Tab')
  await expect(birthday).toHaveValue('01/01/1988')
  await expect(page.getByRole('button',{name:'Verify address'})).toHaveCount(0)
  await expect(page.getByPlaceholder('Street address *')).toHaveAttribute('autocomplete','address-line1')
  await page.getByPlaceholder('Username *',{exact:true}).fill('jordan')
  await page.getByPlaceholder('Password *',{exact:true}).fill('NewPassword123!')
  await page.getByPlaceholder('Confirm password *',{exact:true}).fill('NewPassword123!')
  await page.getByRole('button',{name:'Show password',exact:true}).click()
  await expect(page.getByPlaceholder('Password *',{exact:true})).toHaveAttribute('type','text')
  await page.getByRole('button',{name:'Hide password',exact:true}).click()
  await page.getByRole('button',{name:'Continue',exact:true}).click()
  await expect(page.getByRole('alert')).toContainText('Gender is required.')
  await expect(page.getByRole('combobox',{name:'Gender',exact:true})).toHaveAttribute('aria-invalid','true')
  await expect(page.getByRole('alert')).toBeInViewport()
  await page.getByRole('combobox',{name:'Gender',exact:true}).selectOption('male')
  await page.getByRole('button',{name:'Continue',exact:true}).click()
  await expect(page.getByRole('heading',{name:/^Family member [12] · /})).toHaveText([
    'Family member 1 · Primary account holder',
    'Family member 2 · Child 1',
  ])
  const primaryMember=page.getByRole('region',{name:'Family member 1 · Primary account holder'})
  await expect(primaryMember.getByText('Jordan Rivera',{exact:true})).toBeVisible()
  await expect(primaryMember.getByText('parent@example.test',{exact:true})).toBeVisible()
  await primaryMember.getByRole('button',{name:'Edit primary account holder'}).click()
  await expect(page.getByPlaceholder('First name *',{exact:true})).toHaveValue('Jordan')
  await expect(birthday).toHaveValue('01/01/1988')
  await page.getByRole('button',{name:'Continue',exact:true}).click()
  await expect(page.getByPlaceholder('First name *',{exact:true})).toHaveValue('Casey')
  await expect(page.getByRole('button',{name:'Remove family member 2',exact:true})).toHaveCount(0)
  await page.getByRole('button',{name:'Add member',exact:true}).click()
  await expect(page.getByRole('heading',{name:'Family member 3',exact:true})).toBeVisible()
  await page.getByRole('combobox',{name:'Email *',exact:true}).nth(1).selectOption({label:'Use this family member’s own email'})
  await expect(page.getByPlaceholder('Email address *',{exact:true})).toBeVisible()
  await page.getByRole('button',{name:'Remove family member 3',exact:true}).click()
  await page.getByPlaceholder('Last name *',{exact:true}).fill('Rivera')
  await page.getByRole('combobox',{name:'Gender',exact:true}).selectOption('female')
  await birthday.fill('02/30/2016')
  await page.getByRole('button',{name:'Continue',exact:true}).click()
  await expect(page.getByText('Enter a valid date of birth in MM/DD/YYYY format.')).toBeVisible()
  await birthday.click()
  const calendar=page.getByRole('region',{name:'Birthday calendar'})
  await expect(calendar).toBeVisible()
  await birthday.press('Escape')
  await expect(calendar).toBeHidden()
  await expect(birthday).toBeFocused()
  await birthday.click()
  await calendar.getByRole('combobox',{name:'Year',exact:true}).selectOption('2016')
  await calendar.getByRole('combobox',{name:'Month',exact:true}).selectOption({label:'January'})
  await calendar.getByRole('button',{name:'January 1, 2016',exact:true}).click()
  await expect(calendar).toBeHidden()
  await expect(birthday).toHaveValue('01/01/2016')
  await page.getByRole('button',{name:'Continue',exact:true}).click()
  const enrollments=page.getByRole('heading',{name:'Program enrollment'})
  await expect(enrollments).toBeVisible()
  await expect(page.getByLabel('Program',{exact:true}).first().locator('option:checked')).toHaveText('Gymnastics')
  await expect(page.getByRole('button',{name:'Add class',exact:true})).toBeVisible()
  await expect(page.getByLabel('Family member',{exact:true}).nth(1)).toBeEnabled()
  await expect(page.getByLabel('Family member',{exact:true}).nth(1).locator('option:checked')).toHaveText('Casey Rivera')
  await expect(page.getByLabel('Class',{exact:true}).nth(1).locator('option:checked')).toHaveText('Foundations')
  await expect(page.getByLabel('Class time',{exact:true}).last().locator('option:checked')).toHaveText('Monday 16:00–17:00')
  await expect(page.getByLabel('Enrollment start date').nth(1)).toHaveValue('2027-01-10')
  page.once('dialog',dialog=>dialog.dismiss())
  await page.getByLabel('Program',{exact:true}).nth(1).selectOption('')
  await expect(page.getByLabel('Program',{exact:true}).nth(1)).toHaveValue('1')
  page.once('dialog',dialog=>dialog.accept())
  await page.getByLabel('Program',{exact:true}).nth(1).selectOption('')
  await expect(page.getByLabel('Class',{exact:true}).nth(1)).toHaveValue('')
  await page.getByRole('button',{name:'Reset to coach suggested class'}).click()
  await expect(page.getByLabel('Class',{exact:true}).nth(1)).toHaveValue('6')
  await expect(page.getByLabel('Class time',{exact:true}).last()).toHaveValue('8:9')
  page.once('dialog',dialog=>dialog.accept())
  await page.getByLabel('Program',{exact:true}).nth(1).selectOption('11')
  page.once('dialog',dialog=>dialog.accept())
  await page.getByLabel('Class',{exact:true}).nth(1).selectOption('12')
  page.once('dialog',dialog=>dialog.accept())
  await page.getByLabel('Class time',{exact:true}).last().selectOption('14:15')
  await expect(page.getByLabel('Class time',{exact:true}).last()).toHaveValue('14:15')
  await page.getByRole('button',{name:'Reset to coach suggested class'}).click()
  await expect(page.getByLabel('Program',{exact:true}).nth(1)).toHaveValue('1')
  await expect(page.getByLabel('Class time',{exact:true}).last()).toHaveValue('8:9')

  await page.getByLabel('Family member',{exact:true}).first().selectOption({label:'Jordan Rivera'})
  await page.getByLabel('Class',{exact:true}).first().selectOption('2')
  await page.getByLabel('Class time',{exact:true}).first().selectOption('4:5')
  await page.getByRole('button',{name:'Continue',exact:true}).click()
  await expect(page.getByText('Select an enrollment start date for enrollment 1.')).toBeVisible()
  await page.getByLabel('Enrollment start date').first().fill('2027-01-12')
  if (editEnrollments) {
    await page.getByLabel('Family member',{exact:true}).nth(1).selectOption({label:'Jordan Rivera'})
    await expect(page.getByLabel('Class',{exact:true}).nth(1)).toHaveValue('6')
    await expect(page.getByLabel('Class time',{exact:true}).nth(1)).toHaveValue('8:9')
    await expect(page.getByLabel('Enrollment start date').nth(1)).toHaveValue('2027-01-10')
    await page.getByRole('button',{name:'Add class',exact:true}).click()
    await expect(page.getByLabel('Class',{exact:true})).toHaveCount(3)
    await page.getByRole('button',{name:'Continue',exact:true}).click()
    await expect(page.getByRole('alert')).toContainText('Select a family member for enrollment 3.')
    await page.getByLabel('Family member',{exact:true}).nth(2).selectOption({label:'Casey Rivera'})
    await page.getByRole('button',{name:'Continue',exact:true}).click()
    await expect(page.getByRole('alert')).toContainText('Select a class for enrollment 3.')
    await page.getByLabel('Program',{exact:true}).nth(2).selectOption('11')
    await page.getByLabel('Class',{exact:true}).nth(2).selectOption('12')
    await page.getByLabel('Enrollment start date').nth(2).fill('2027-01-15')
    await page.getByRole('button',{name:'Continue',exact:true}).click()
    await expect(page.getByRole('alert')).toContainText('Select a class time for enrollment 3.')
    await page.getByRole('button',{name:'Go to field',exact:true}).click()
    await expect(page.getByRole('checkbox',{name:'Friday 16:00–17:00',exact:true})).toBeFocused()
    await page.getByRole('checkbox',{name:'Friday 16:00–17:00',exact:true}).check()
  }
  if (removeSuggested) {
    page.once('dialog',dialog=>dialog.accept())
    await page.getByRole('button',{name:'Remove class',exact:true}).first().click()
    await expect(page.getByLabel('Class',{exact:true})).toHaveCount(1)
    await expect(page.getByLabel('Class',{exact:true})).toHaveValue('6')
    await expect(page.getByLabel('Class time',{exact:true})).toHaveValue('8:9')
  }
  await page.getByRole('button',{name:'Continue',exact:true}).click()
  await page.getByRole('button',{name:/Create account/i}).click()
  await expect(page.getByRole('alert')).toContainText('Please agree')
  await expect(page.getByRole('checkbox').first()).toHaveAttribute('aria-invalid','true')
  await page.getByRole('checkbox').first().check()
  await page.getByRole('checkbox',{name:'I AGREE TO THE SELECTED WAIVERS ABOVE'}).check()
  await page.getByPlaceholder('Legal name').fill('Jordan Rivera')
  await page.getByRole('button',{name:/Create account|Complete signup|Finish|Submit/i}).click()
  await expect(page).toHaveURL('/?enrollment=checkout')
  expect(completion).toMatchObject({
    token:'fixture-token',session:'proof',primaryAdult:{username:'jordan',password:'NewPassword123!',email:'parent@example.test',dateOfBirth:'1988-01-01'},
    additionalMembers:[{firstName:'Casey',lastName:'Rivera',dateOfBirth:'2016-01-01'}],
    enrollments:[
      ...(!removeSuggested ? [{memberIndex:0,classEventId:2,schedulingFormId:3,slotGroupId:4,timeSlotId:5,enrollmentStartDate:'2027-01-12'}] : []),
      {memberIndex:editEnrollments ? 0 : 1,classEventId:6,schedulingFormId:7,slotGroupId:8,timeSlotId:9,enrollmentStartDate:'2027-01-10'},
      ...(editEnrollments ? [{memberIndex:1,classEventId:12,schedulingFormId:13,slotGroupId:14,timeSlotId:15,enrollmentStartDate:'2027-01-15'}] : []),
    ],
  })
  await page.goto('/signup/lead?invite=8&token=fixture-token')
  await page.getByLabel('Username',{exact:true}).fill('jordan')
  await page.getByLabel('Password',{exact:true}).fill('NewPassword123!')
  await page.getByRole('button',{name:'Sign in to finish registration'}).click()
  await expect(page).toHaveURL('/?enrollment=checkout')
  expect(memberLogins).toEqual([
    {emailOrUsername:'jordan',password:'NewPassword123!'},
    {emailOrUsername:'jordan',password:'NewPassword123!'},
  ])
  await expect.poll(()=>page.evaluate(()=>JSON.parse(sessionStorage.getItem('vortex_member_enrollment_draft_v1:9:10') || 'null'))).toMatchObject({cart:[editEnrollments
    ? {classEventId:12,enrollmentStartDate:'2027-01-15'}
    : {classEventId:6,enrollmentStartDate:'2027-01-10'}]})
  if (editEnrollments) {
    await expect.poll(()=>page.evaluate(()=>JSON.parse(sessionStorage.getItem('vortex_member_enrollment_draft_v1:9:9') || 'null'))).toMatchObject({cart:[
      {classEventId:2,enrollmentStartDate:'2027-01-12'},
      {classEventId:6,enrollmentStartDate:'2027-01-10'},
    ]})
  }
})

}

test('class and program archives use their actions and display the active-class guard',async({page})=>{
  let archivedClass=false
  await page.addInitScript(()=>{localStorage.setItem('vortex_admin','true');localStorage.setItem('adminToken','fixture');localStorage.setItem('vortex-admin-info',JSON.stringify({id:1,isMaster:false}));localStorage.setItem('vortex_admin_portal','new-admin')})
  const klass={id:2,formId:3,programsId:1,name:'Foundations',programName:'Gymnastics',isActive:true,enrolledCount:0,capacity:10,waitlistCount:0,details:{}}
  await page.route('**/api/**',async route=>{
    const path=new URL(route.request().url()).pathname
    let data:unknown=[]
    if(path.endsWith('/new-admin/families')) data={rows:[],total:0,page:1,pageSize:25,totalPages:1}
    if(path==='/api/admin/access/me')data={isMasterAdmin:false,permissions:['classes.view','classes.manage','members.view','members.edit','scheduling.manage'],roles:['ADMIN'],user:{id:1}}
    if(path.endsWith('/new-admin/classes')) data={rows:archivedClass?[]:[klass],total:archivedClass?0:1,page:1,pageSize:25,totalPages:1}
    if(path.endsWith('/new-admin/classes/2/roster')) data={rows:[],total:0,page:1,pageSize:25,totalPages:0}
    if(path.endsWith('/new-admin/classes/2')) data={class:klass,groups:[],roster:{rows:[],total:0,page:1,pageSize:25,totalPages:1}}
    if(path==='/api/admin/programs/2/archive')archivedClass=true
    if(path==='/api/admin/programs-top')data=[{id:1,displayName:'Gymnastics',archived:false}]
    if(path==='/api/admin/programs-top/1/archive'&&!archivedClass)return route.fulfill({status:409,json:{success:false,message:'Close or archive all active classes before archiving this program.'}})
    await route.fulfill({json:{success:true,data}})
  })
  await page.goto('/')
  await page.getByRole('button',{name:'Open Classes & schedules',exact:true}).click()
  await page.getByRole('button',{name:'Edit program',exact:true}).click()
  let dialog=page.getByRole('dialog',{name:'Edit program'})
  await dialog.getByRole('combobox',{name:'Program',exact:true}).selectOption('1')
  await dialog.getByRole('button',{name:'Archive program',exact:true}).click()
  await page.getByRole('dialog',{name:'Archive item',exact:true}).getByLabel('Type ARCHIVE to confirm').fill('ARCHIVE')
  await page.getByRole('dialog',{name:'Archive item',exact:true}).getByRole('button',{name:'Archive',exact:true}).click()
  await expect(dialog.getByRole('alert')).toContainText('all active classes')
  await dialog.getByRole('button',{name:'Close Edit program'}).click()
  await page.getByRole('button',{name:'Foundations',exact:true}).click()
  await page.getByRole('button',{name:'Archive class',exact:true}).click()
  await page.getByRole('dialog',{name:'Archive item',exact:true}).getByLabel('Type ARCHIVE to confirm').fill('ARCHIVE')
  await page.getByRole('dialog',{name:'Archive item',exact:true}).getByRole('button',{name:'Archive',exact:true}).click()
  await expect(page.getByText('No classes match this search.')).toBeVisible()
  await page.getByRole('button',{name:'Edit program',exact:true}).click()
  dialog=page.getByRole('dialog',{name:'Edit program'})
  await dialog.getByRole('combobox',{name:'Program',exact:true}).selectOption('1')
  await dialog.getByRole('button',{name:'Archive program',exact:true}).click()
  await page.getByRole('dialog',{name:'Archive item',exact:true}).getByLabel('Type ARCHIVE to confirm').fill('ARCHIVE')
  await page.getByRole('dialog',{name:'Archive item',exact:true}).getByRole('button',{name:'Archive',exact:true}).click()
  await expect(dialog).toBeHidden()
})
