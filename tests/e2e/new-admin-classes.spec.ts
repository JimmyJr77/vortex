import { expect, test, type Page } from '@playwright/test'

test('class managers can set availability by schedule, edit classes, and manage programs from Admin', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('vortex_admin', 'true')
    localStorage.setItem('adminToken', 'e2e-admin-token')
    localStorage.setItem('vortex-admin-info', JSON.stringify({ id: 1, name: 'Class Manager', isMaster: false }))
    localStorage.setItem('vortex_admin_portal', 'new-admin')
  })
  const programs = [{ id: 2, displayName: 'Gymnastics', abridgedName: 'Gym', description: 'Original program', archived: false }]
  const details = { displayName: 'Tumbling', abridgedName: 'Tumble', description: 'Original class', isActive: true }
  const scheduleGroups = [
    {
      id: 10, enrolledCount: 4, capacity: 10, waitlistCount: 2,
      slots: [
        { id: 1, dayOfWeek: 1, startTime: '16:00:00', endTime: '17:00:00', allowDropIns: true, allowFreeTrials: true },
        { id: 2, dayOfWeek: 3, startTime: '18:00:00', endTime: '19:00:00', allowDropIns: true, allowFreeTrials: true },
      ],
    },
    {
      id: 20, enrolledCount: 7, capacity: 8, waitlistCount: 3,
      slots: [{ id: 3, dayOfWeek: 5, startTime: '15:00:00', endTime: '16:00:00', allowDropIns: true, allowFreeTrials: true }],
    },
  ]
  await page.route('**/api/**', async route => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    let data: unknown = []
    if (path === '/api/admin/access/me') data = { isMasterAdmin: false, permissions: ['classes.view', 'classes.manage'], roles: ['ADMIN'], user: { id: 1 } }
    if (path === '/api/admin/new-admin/classes') {
      data = { rows: [{ id: 1, programsId: 2, name: details.displayName, programName: programs[0].displayName, details, monthlyPriceCents: 12000, costAmountCents: 12000, costUnit: 'per_month', scheduleGroups, schedules: scheduleGroups.flatMap(group => group.slots), isActive: true, capacity: 18, enrolledCount: 11, waitlistCount: 5 }], total: 1, page: 1, pageSize: 25, totalPages: 1 }
    }
    if (path === '/api/admin/new-admin/classes/1' && req.method() === 'PUT') {
      expect(req.postDataJSON()).toMatchObject({ displayName: 'Advanced Tumbling', description: 'Updated class', abridgedName: 'Tumble', isActive: true, monthlyPriceCents: 13500 })
      Object.assign(details, req.postDataJSON())
    }
    if (path === '/api/admin/new-admin/classes/1/drop-ins' && req.method() === 'PATCH') {
      expect(req.postDataJSON()).toEqual({ scope: 'class', timeSlotId: 1, allowFreeTrials: false })
      scheduleGroups[0].slots[0].allowFreeTrials = false
    }
    if (path === '/api/admin/programs-top') {
      if (req.method() === 'POST') {
        expect(req.postDataJSON()).toMatchObject({ name: 'Parkour', displayName: 'Parkour', description: 'New program' })
        programs.push({ id: 3, archived: false, ...req.postDataJSON() })
      }
      data = programs
    }
    if (path === '/api/admin/programs-top/2' && req.method() === 'PUT') {
      expect(req.postDataJSON()).toMatchObject({ displayName: 'Gymnastics Academy', description: 'Updated program', abridgedName: 'Gym' })
      Object.assign(programs[0], req.postDataJSON())
    }
    await route.fulfill({ json: { success: true, data } })
  })

  await page.goto('/')
  await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button', { name: 'Classes & schedules', exact: true }).click()
  await expect(page.getByRole('columnheader', { name: 'Class Cost' })).toBeVisible()
  await expect(page.getByRole('columnheader')).toHaveText(['Program','Class','Class Cost','Days & times','Enrolled','Capacity','Waitlisted','Status','Actions'])
  for (const [label,key] of [['Program','program'],['Class','class'],['Class Cost','cost'],['Days & times','schedule'],['Enrolled','enrolled'],['Capacity','capacity'],['Waitlisted','waitlisted'],['Status','status']]) {
    const header=page.getByRole('columnheader',{name:label,exact:true})
    const request=page.waitForRequest(req=>new URL(req.url()).pathname==='/api/admin/new-admin/classes' && new URL(req.url()).searchParams.get('sort')===key && new URL(req.url()).searchParams.get('direction')==='asc')
    await header.getByRole('button').click()
    await request
    await expect(header).toHaveAttribute('aria-sort','ascending')
    const reverse=page.waitForRequest(req=>new URL(req.url()).pathname==='/api/admin/new-admin/classes' && new URL(req.url()).searchParams.get('sort')===key && new URL(req.url()).searchParams.get('direction')==='desc')
    await header.getByRole('button').click()
    await reverse
    await expect(header).toHaveAttribute('aria-sort','descending')
  }

  const mondayAndWednesday = page.getByRole('row').filter({ has: page.getByText('Mon · 4:00 PM–5:00 PM', { exact: true }) })
  const friday = page.getByRole('row').filter({ has: page.getByText('Fri · 3:00 PM–4:00 PM', { exact: true }) })
  await expect(mondayAndWednesday.getByText('Wed · 6:00 PM–7:00 PM', { exact: true })).toBeVisible()
  await expect(mondayAndWednesday.getByRole('cell').filter({ hasText: /^\d+$/ })).toHaveText(['4', '10', '2'])
  await expect(friday.getByRole('cell').filter({ hasText: /^\d+$/ })).toHaveText(['7', '8', '3'])
  const mondayAvailability = page.getByRole('button', { name: 'Edit drop-ins and free trials for Tumbling · Mon · 4:00 PM–5:00 PM', exact: true })
  await mondayAvailability.click()
  const availability = page.getByRole('dialog', { name: 'Booking availability' })
  await expect(availability.getByRole('checkbox', { name: 'Allow drop-ins' })).toBeChecked()
  await availability.getByRole('checkbox', { name: 'Allow free trials' }).uncheck()
  await availability.getByRole('button', { name: 'Save availability' }).click()
  await expect(mondayAvailability).toHaveText('Drop-ins: Allowed · Free trials: Blocked')
  await expect(page.getByRole('button', { name: 'Edit drop-ins and free trials for Tumbling · Wed · 6:00 PM–7:00 PM', exact: true })).toHaveText('Drop-ins: Allowed · Free trials: Allowed')
  await page.getByRole('button', { name: 'Edit class: Tumbling' }).click()
  await expect(page.getByLabel('Monthly price ($)', { exact: true })).toHaveValue('120.00')
  await expect(page.getByText('$40.00', { exact: true })).toBeVisible()
  await page.getByLabel('Monthly price ($)', { exact: true }).fill('135')
  await expect(page.getByText('$45.00', { exact: true })).toBeVisible()
  await expect(page.getByLabel('Description', { exact: true })).toHaveValue('Original class')
  await page.getByLabel('Class or Event Name').fill('Advanced Tumbling')
  await page.getByLabel('Description', { exact: true }).fill('Updated class')
  await page.getByRole('button', { name: 'Update class/event' }).click()
  await expect(page.getByRole('button', { name: 'Edit class: Advanced Tumbling' })).toBeVisible()

  await page.getByRole('button', { name: 'Edit program', exact: true }).click()
  const editor = page.getByRole('dialog', { name: 'Edit program' })
  await editor.getByRole('combobox', { name: 'Program' }).selectOption('2')
  await expect(editor.getByLabel('Description')).toHaveValue('Original program')
  await editor.getByLabel('Program name').fill('Gymnastics Academy')
  await editor.getByLabel('Description').fill('Updated program')
  await editor.getByRole('button', { name: 'Save program' }).click()
  await expect(page.getByRole('cell', { name: 'Gymnastics Academy' })).toBeVisible()

  await page.getByRole('button', { name: 'Create program', exact: true }).click()
  const creator = page.getByRole('dialog', { name: 'Create program' })
  await creator.getByLabel('Program name').fill('Parkour')
  await creator.getByLabel('Description').fill('New program')
  await creator.getByRole('button', { name: 'Create program', exact: true }).click()
  await expect(creator).toBeHidden()
  await page.getByRole('button', { name: 'Create class', exact: true }).click()
  await page.getByRole('combobox').filter({ has: page.locator('option[value="3"]') }).selectOption({ label: 'Parkour' })
})

type AvailabilityChange = { scope: 'class'; timeSlotId: number; allowFreeTrials: boolean; allowDropIns?: boolean }

async function openClassSchedules(page: Page, { canManage = true, archived = false, rejectSaves = 0, isTrialAssessment = false } = {}) {
  const writes: AvailabilityChange[] = []
  const slots = [
    { id: 101, dayOfWeek: 1, weekLetter: null, specificDate: null, startTime: '16:00:00', endTime: '17:00:00', isActive: true, allowDropIns: true, allowFreeTrials: true, isTrialAssessment },
    { id: 102, dayOfWeek: 3, weekLetter: null, specificDate: null, startTime: '18:00:00', endTime: '19:00:00', isActive: true, allowDropIns: true, allowFreeTrials: true, isTrialAssessment },
  ]
  const groups = [{ id: 10, capacity: 10, enrolledCount: 4, reservedCount: 1, waitlistCount: 2, activeStart: null, activeEnd: null, slots }]
  const klass = {
    id: 1, formId: 5, programsId: 2, name: 'Tumbling', programName: 'Gymnastics', isActive: true, archived,
    capacity: 10, enrolledCount: 4, reservedCount: 1, waitlistCount: 2, scheduleGroups: groups,
    details: { displayName: 'Tumbling', isActive: true },
  }
  const emptyPage = { rows: [], total: 0, page: 1, pageSize: 25, totalPages: 0 }
  await page.addInitScript(() => {
    localStorage.setItem('vortex_admin', 'true')
    localStorage.setItem('adminToken', 'class-detail-availability-fixture')
    localStorage.setItem('vortex-admin-info', JSON.stringify({ id: 1, name: 'Class manager' }))
    localStorage.setItem('vortex_admin_portal', 'new-admin')
  })
  await page.route('**/api/**', async route => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    let data: unknown = []
    if (path === '/api/admin/access/me') data = {
      isMasterAdmin: false, permissions: ['classes.view', 'members.view', ...(canManage ? ['classes.manage'] : [])], roles: ['ADMIN'], user: { id: 1 },
    }
    if (path === '/api/admin/new-admin/classes') data = { ...emptyPage, rows: [klass], total: 1, totalPages: 1 }
    if (path === '/api/admin/new-admin/classes/1') data = { class: klass, groups, roster: emptyPage }
    if (path === '/api/admin/new-admin/classes/1/roster') data = emptyPage
    if (path === '/api/admin/new-admin/classes/1/drop-ins' && req.method() === 'PATCH') {
      const change = req.postDataJSON() as AvailabilityChange
      writes.push(change)
      if (rejectSaves > 0) {
        rejectSaves -= 1
        await route.fulfill({ status: 409, json: { success: false, message: 'Unable to save availability. Please retry.' } })
        return
      }
      const slot = slots.find(time => time.id === change.timeSlotId)
      expect(slot).toBeDefined()
      if (slot) {
        if (change.allowDropIns != null) slot.allowDropIns = change.allowDropIns
        slot.allowFreeTrials = change.allowFreeTrials
      }
    }
    await route.fulfill({ json: { success: true, data } })
  })
  await page.goto('/')
  await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button', { name: 'Classes & schedules', exact: true }).click()
  await page.getByRole('button', { name: 'Tumbling', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Schedules & capacity', exact: true })).toBeVisible()
  return { writes }
}

function detailAvailability(page: Page, day: 'Mon' | 'Wed') {
  return page.getByRole('button', {
    name: `Edit drop-ins and free trials for Tumbling · ${day} · ${day === 'Mon' ? '4:00 PM–5:00 PM' : '6:00 PM–7:00 PM'}`, exact: true,
  })
}

test('class details save drop-ins and free trials independently for the selected schedule time', async ({ page }) => {
  const { writes } = await openClassSchedules(page)
  await expect(page.getByRole('button', { name: 'Edit schedules', exact: true })).toHaveCount(0)
  const monday = page.getByRole('button', { name: 'Monday · 4:00 PM–5:00 PM', exact: true })
  await monday.click()
  await detailAvailability(page, 'Mon').click()
  const dialog = page.getByRole('dialog', { name: 'Booking availability' })
  await dialog.getByRole('checkbox', { name: 'Allow drop-ins', exact: true }).uncheck()
  await dialog.getByRole('button', { name: 'Save availability', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(detailAvailability(page, 'Mon')).toHaveText('Drop-ins: Blocked · Free trials: Allowed')
  await expect(monday).toHaveAttribute('aria-pressed', 'true')
  await expect(detailAvailability(page, 'Wed')).toHaveText('Drop-ins: Allowed · Free trials: Allowed')
  expect(writes).toEqual([{ scope: 'class', timeSlotId: 101, allowDropIns: false, allowFreeTrials: true }])

  await detailAvailability(page, 'Mon').click()
  await expect(dialog.getByRole('checkbox', { name: 'Allow drop-ins', exact: true })).not.toBeChecked()
  await expect(dialog.getByRole('checkbox', { name: 'Allow free trials', exact: true })).toBeChecked()
  await dialog.getByRole('checkbox', { name: 'Allow free trials', exact: true }).uncheck()
  await dialog.getByRole('button', { name: 'Save availability', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(detailAvailability(page, 'Mon')).toHaveText('Drop-ins: Blocked · Free trials: Blocked')
  expect(writes[1]).toEqual({ scope: 'class', timeSlotId: 101, allowFreeTrials: false })
  await expect(detailAvailability(page, 'Wed')).toHaveText('Drop-ins: Allowed · Free trials: Allowed')

  await page.getByRole('button', { name: 'All classes', exact: true }).click()
  await expect(detailAvailability(page, 'Mon')).toHaveText('Drop-ins: Blocked · Free trials: Blocked')
  await page.getByRole('button', { name: 'Tumbling', exact: true }).click()
  await expect(detailAvailability(page, 'Mon')).toHaveText('Drop-ins: Blocked · Free trials: Blocked')
  await expect(detailAvailability(page, 'Wed')).toHaveText('Drop-ins: Allowed · Free trials: Allowed')
})

test('failed availability changes in class details retain the choices for retry', async ({ page }) => {
  const { writes } = await openClassSchedules(page, { rejectSaves: 1 })
  await detailAvailability(page, 'Wed').click()
  const dialog = page.getByRole('dialog', { name: 'Booking availability' })
  await dialog.getByRole('checkbox', { name: 'Allow drop-ins', exact: true }).uncheck()
  await dialog.getByRole('checkbox', { name: 'Allow free trials', exact: true }).uncheck()
  await dialog.getByRole('button', { name: 'Save availability', exact: true }).click()
  await expect(dialog.getByText('Unable to save availability. Please retry.', { exact: true })).toBeVisible()
  await expect(dialog.getByRole('checkbox', { name: 'Allow drop-ins', exact: true })).not.toBeChecked()
  await expect(dialog.getByRole('checkbox', { name: 'Allow free trials', exact: true })).not.toBeChecked()
  await expect(detailAvailability(page, 'Wed')).toHaveText('Drop-ins: Allowed · Free trials: Allowed')
  await dialog.getByRole('button', { name: 'Save availability', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(detailAvailability(page, 'Wed')).toHaveText('Drop-ins: Blocked · Free trials: Blocked')
  await expect(detailAvailability(page, 'Mon')).toHaveText('Drop-ins: Allowed · Free trials: Allowed')
  expect(writes).toEqual(Array.from({ length: 2 }, () => ({ scope: 'class', timeSlotId: 102, allowDropIns: false, allowFreeTrials: false })))
})

for (const scenario of [{ name: 'view-only access', canManage: false, archived: false }, { name: 'an archived class', canManage: true, archived: true }]) {
  test(`class details show availability without edit controls for ${scenario.name}`, async ({ page }) => {
    const { writes } = await openClassSchedules(page, scenario)
    await expect(page.getByText('Drop-ins: Allowed · Free trials: Allowed', { exact: true })).toHaveCount(2)
    await expect(page.getByRole('button', { name: /^Edit drop-ins and free trials/ })).toHaveCount(0)
    expect(writes).toEqual([])
  })
}

test('trial assessment schedules only offer the free-trial availability setting', async ({ page }) => {
  const { writes } = await openClassSchedules(page, { isTrialAssessment: true })
  await expect(detailAvailability(page, 'Mon')).toHaveText('Free trials: Allowed')
  await detailAvailability(page, 'Mon').click()
  const dialog = page.getByRole('dialog', { name: 'Booking availability' })
  await expect(dialog.getByRole('checkbox', { name: 'Allow drop-ins', exact: true })).toHaveCount(0)
  await dialog.getByRole('checkbox', { name: 'Allow free trials', exact: true }).uncheck()
  await dialog.getByRole('button', { name: 'Save availability', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(detailAvailability(page, 'Mon')).toHaveText('Free trials: Blocked')
  expect(writes).toEqual([{ scope: 'class', timeSlotId: 101, allowFreeTrials: false }])
})

test('January placement review groups original times under each athlete', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('vortex_admin', 'true')
    localStorage.setItem('adminToken', 'e2e-admin-token')
    localStorage.setItem('vortex-admin-info', JSON.stringify({ id: 1, name: 'Class Manager' }))
    localStorage.setItem('vortex_admin_portal', 'new-admin')
  })
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname
    let data: unknown = []
    if (path === '/api/admin/access/me') data = { isMasterAdmin: false, permissions: ['classes.view','members.view'], roles: ['ADMIN'], user: { id: 1 } }
    if (path === '/api/admin/new-admin/classes') data = { rows: [], total: 0, page: 1, pageSize: 25, totalPages: 1 }
    if (path === '/api/admin/new-admin/january-schedule') data = {
      applied: true, total: 2,
      schedule: [1,2].map(section=>({form:11,title:'Dirt Devils',day:6,start:'09:30',end:'10:30',
        section,sectionLimit:3,code:'section-'+section,capacity:4,remaining:section===1?0:4})),
      oneTime: [
        {id: 101, name: 'Trial Visitor', trial: true, date: '2027-01-01', start:'17:30', end:'18:30', title: 'Dirt Devils', exception:true},
        {id: 102, name: 'Swap Visitor', swapped: true, date: '2027-01-02', start:'09:30', end:'10:30', title:'Little Twisters'},
      ],
      waiting: [1,3].map(day => ({ name: 'Test Athlete', member: 5, family: 6, day, id: day,
        age: 9, start: '16:00', end: '17:30', form: 22, title: 'Cyclones', program: 'Development Gymnastics',
        status: 'confirmed', since: '2026-09-01', groupId: 33, slotId: 34, reason: 'No exact match' })),
    }
    await route.fulfill({ json: { success: true, data } })
  })
  await page.goto('/')
  await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button', { name: 'Classes & schedules', exact: true }).click()
  await page.getByRole('button', { name: 'January Orphan schedule' }).click()
  await expect(page.getByText('ACTIVE · JANUARY SCHEDULE', {exact:false})).toBeVisible()
  await page.getByText('January weekly schedule · 2 times').click()
  await expect(page.getByRole('row').filter({hasText:'Section 1 of 3'})).toContainText('Full · 0 of 4 left')
  await expect(page.getByRole('row').filter({hasText:'Section 2 of 3'})).toContainText('4 of 4 spots left')
  const visits = page.getByRole('region', {name: 'One-time enrollments'})
  await expect(visits.getByRole('listitem')).toHaveCount(2)
  await expect(visits).toContainText('Fri, Jan 1, 2027 · 5:30 pm – 6:30 pm ET')
  await expect(visits.getByText('Outside weekly schedule', {exact:true})).toHaveCount(1)
  await expect(visits).toContainText('Class swap')
  await expect(visits.getByRole('button', {name:'Choose January class'})).toHaveCount(0)
  const entry = page.getByRole('article').filter({ hasText: 'Test Athlete' })
  await expect(entry).toHaveCount(1)
  await expect(entry).toContainText('2 weekly spots')
  await expect(entry.getByRole('button', {name: 'Choose January class'})).toHaveCount(0)
  for (const day of ['Mon','Wed']) await expect(entry).toContainText('Cyclones (Intermediate) · ' + day + ' 4:00 pm – 5:30 pm')
  await expect(entry).toContainText('Enrollment #3 · confirmed since 2026-09-01')
})

test('January placements show seats, save one time and refresh the remaining enrollment', async ({page}) => {
  await page.addInitScript(() => {
    localStorage.setItem('vortex_admin','true')
    localStorage.setItem('adminToken','e2e-admin-token')
    localStorage.setItem('vortex-admin-info',JSON.stringify({id:1,name:'Staff'}))
    localStorage.setItem('vortex_admin_portal','new-admin')
  })
  const athlete = { name:'Test Athlete', member:5, family:6, age:10, start:'16:00', end:'17:30', form:22,
    title:'Cyclones', program:'Development Gymnastics', status:'confirmed', since:'2026-09-01', reason:'No exact match' }
  let saved = false
  await page.route('**/api/**', async route => {
    const req = route.request()
    const url = new URL(req.url()).pathname
    let data: unknown = []
    if (url.endsWith('/access/me')) data = {isMasterAdmin:true,permissions:[],roles:['ADMIN'],user:{id:1}}
    if (url.endsWith('/new-admin/classes')) data = {rows:[],total:0,page:1,pageSize:25,totalPages:1}
    if (url.endsWith('/january-schedule')) data = {
      applied:false, total:2,
      schedule:[1,3,5].map(day=>({form:22,title:'Cyclones',day,start:'17:30',end:'19:00',code:String(day),capacity:8,remaining:day===3?0:day===1&&saved?1:2})),
      waiting:(saved?[3]:[1,3]).map(day=>({...athlete,id:day,day,groupId:10+day,slotId:20+day,blocked:saved?{'1':'Time conflict','3':'Full'}:{'3':'Full'}})),
      placed:saved?[{...athlete,id:1,day:1,groupId:11,slotId:21,blocked:{},manual:'1'}]:[],
    }
    if (url.endsWith('/january-schedule/1/move')) {
      expect(req.method()).toBe('POST')
      expect(req.postDataJSON()).toEqual({member:5,groupId:11,slotId:21,code:'1',applied:false})
      saved=true
    }
    if (url.endsWith('/january-schedule/3/move')) return route.fulfill({status:409,json:{success:false,message:'This time is full.'}})
    await route.fulfill({json:{success:true,data}})
  })
  await page.goto('/')
  await page.getByRole('navigation',{name:'Admin sections'}).getByRole('button',{name:'Classes & schedules',exact:true}).click()
  await page.getByRole('button',{name:'January Orphan schedule'}).click()
  const pick=page.getByRole('button',{name:'Choose January class'})
  await expect(pick).toHaveCount(2)
  await pick.first().click()
  const dialog=page.getByRole('dialog')
  await expect(dialog.getByRole('radio',{name:/Wed.*Full/})).toBeDisabled()
  const save=dialog.getByRole('button',{name:'Save January placement'})
  await expect(save).toBeDisabled()
  await dialog.getByRole('radio',{name:/Mon.*2 of 8 spots left/}).check()
  await save.click()
  await expect(pick).toHaveCount(1)
  await page.getByText('Saved January placements · 1').click()
  await expect(page.getByRole('button',{name:'Change placement'})).toBeVisible()
  await pick.click()
  await expect(dialog.getByRole('radio',{name:/Mon.*1 of 8 spots left.*Time conflict/})).toBeDisabled()
  await dialog.getByRole('radio',{name:/Fri/}).check()
  await save.click()
  await expect(page.getByText('This time is full.')).toBeVisible()
  await expect(pick).toHaveCount(1)
})

test('January age override is explicit, resets on class change and leaves full or conflicting times locked',async({page})=>{
  await page.addInitScript(()=>{
    localStorage.setItem('vortex_admin','true')
    localStorage.setItem('adminToken','e2e-admin-token')
    localStorage.setItem('vortex-admin-info',JSON.stringify({id:1,name:'Staff'}))
    localStorage.setItem('vortex_admin_portal','new-admin')
  })
  const row = { name:'Test Athlete', member:5, family:6, age:6, start:'18:00', end:'19:30', form:30,
    title:'Tornadoes', program:'Fit & Flip', status:'confirmed', since:'2026-09-01', reason:'Outside ages 7–15',
    id:1,day:2,groupId:11,slotId:21,blocked:{a:'Ages 7–9',b:'Full',c:'Time conflict'},ageOverrideCodes:['a'] }
  const schedule = ['a','b','c'].map((code,i)=>({code,form:'twisters',fit:true,title:'Twisters',day:i+2,
    start:'19:00',end:'20:30',capacity:12,remaining:i===1?0:3}))
  let saved=false
  await page.route('**/api/**',async route=>{
    const req=route.request()
    const url=new URL(req.url()).pathname
    let data:unknown=[]
    if(url.endsWith('/access/me')) data={isMasterAdmin:false,permissions:['classes.view','members.view','members.edit','scheduling.manage'],roles:['ADMIN'],user:{id:1}}
    if(url.endsWith('/new-admin/classes')) data={rows:[],total:0,page:1,pageSize:25,totalPages:1}
    if(url.endsWith('/january-schedule')) data={applied:false,total:1,
      schedule:[...schedule,{code:'d',form:9,fit:false,title:'Beginners',day:5,start:'16:00',end:'17:30',capacity:8,remaining:3}],
      waiting:saved?[]:[row],placed:saved?[{...row,manual:'a',overrideAge:true}]:[]}
    if(url.endsWith('/january-schedule/1/move')){
      expect(req.postDataJSON()).toEqual({member:5,groupId:11,slotId:21,code:'a',applied:false,overrideAge:true})
      saved=true
    }
    await route.fulfill({json:{success:true,data}})
  })
  await page.goto('/')
  await page.getByRole('navigation',{name:'Admin sections'}).getByRole('button',{name:'Classes & schedules',exact:true}).click()
  await page.getByRole('button',{name:'January Orphan schedule'}).click()
  await page.getByRole('button',{name:'Choose January class'}).click()
  const dialog=page.getByRole('dialog')
  const override=dialog.getByRole('checkbox',{name:/Override age restriction/})
  const time=dialog.getByRole('radio',{name:/Tue/})
  const save=dialog.getByRole('button',{name:'Save January placement'})
  await expect(override).not.toBeChecked()
  await expect(time).toBeDisabled()
  await override.check()
  await time.check()
  await expect(dialog.getByRole('radio',{name:/Wed.*Full/})).toBeDisabled()
  await expect(dialog.getByRole('radio',{name:/Thu.*Time conflict/})).toBeDisabled()
  await override.uncheck()
  await expect(save).toBeDisabled()
  await override.check()
  await dialog.getByRole('combobox').selectOption('9')
  await expect(override).toHaveCount(0)
  await dialog.getByRole('combobox').selectOption('twisters')
  await expect(override).not.toBeChecked()
  await override.check()
  await time.check()
  await save.click()
  await page.getByText('Saved January placements · 1').click()
  await expect(page.getByText(/→ Fit & Flip · Twisters.*Age override/)).toBeVisible()
})
