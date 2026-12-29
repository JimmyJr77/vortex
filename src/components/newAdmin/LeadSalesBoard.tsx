import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowDownWideNarrow, ChevronLeft, ChevronRight, Columns3, List, Search, Settings2, SlidersHorizontal } from 'lucide-react'
import { allowed, request, useRead, useSearch } from './api'
import { button, Dialog, Empty, ErrorNotice, input, Loading, primary } from './shared'
import { archivedFamily, contactTarget, pipelineDate, type PipelineProps } from './leadPipelineTypes'
import { PipelineDialog } from './LeadPipelineDetail'
import type { LeadAction } from './LeadPipelineActions'
import { appointmentLabel, LeadCard, LeadCardDialog, KinMatch, KinOrigin, PaymentFlag, SalesIndicators, type CardAction, type OpenCard } from './LeadSalesCard'
import LeadSalesSettings from './LeadSalesSettings'
import LeadSalesTexts from './LeadSalesTexts'
import { cardPath, jsonBody, salesPath, salesSorts, salesStatuses, type ReplyState, type SalesBoard, type SalesCard, type SalesColumn, type SalesPreferences } from './leadSalesTypes'
import './LeadSalesBoard.css'

const initialFilters = { status: 'open', stage: '', owner: '', source: '', tag: '' }
const boardPageSize = 20
const saveSalesCard = (card: SalesCard, patch: Record<string, unknown>) =>
  request(cardPath(card) + (patch.appointment ? '/appointment' : ''), jsonBody('PATCH', { ...patch, version: card.version }))

export default function LeadSalesBoard({ onChanged, ...props }: PipelineProps & { onChanged: () => void }) {
  const { access, revision, onOpenFamily, onOpenMember } = props
  const [searchInput, setSearch] = useState('')
  const search = useSearch(searchInput)
  const [filters, setFilters] = useState(initialFilters)
  const [draft, setDraft] = useState(initialFilters)
  const [settings, setSettings] = useState<SalesPreferences | null>(null)
  const [savingSettings, setSavingSettings] = useState(false)
  const [modal, setModal] = useState<'filters' | 'settings' | null>(null)
  const [selected, setSelected] = useState<{ card: SalesCard; action: CardAction } | null>(null)
  const [activity, setActivity] = useState<{ card: SalesCard; action: LeadAction; options: SalesBoard } | null>(null)
  const [moving, setMoving] = useState<string | null>(null)
  const [dragging, setDragging] = useState<SalesCard | null>(null)
  const [over, setOver] = useState<string | null>(null)
  const [limits, setLimits] = useState<Record<string, number>>({})
  const [page, setPage] = useState(1)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const [pollRevision, setPollRevision] = useState(0)
  const rail = useRef<HTMLDivElement | null>(null)
  const scrollLeft = useRef(0)
  const params = new URLSearchParams({ ...filters, search, page: String(page) })
  if (settings) { params.set('display', settings.display); params.set('sort', settings.sort) }
  for (const [stage, limit] of Object.entries(limits)) params.set('limit_' + stage, String(limit))
  const data = useRead<SalesBoard>(salesPath + '?' + params, revision + pollRevision, true)
  const board = data.data
  const preferences = settings ?? board?.settings
  const sorted = preferences?.stageOrder.map(id => board?.columns.find(column => column.id === id))
    .filter((item): item is SalesColumn => Boolean(item)) ?? []
  const visibleColumns = sorted.filter(column => !preferences?.hiddenStages?.includes(column.id))
  const displayedColumns = visibleColumns.filter(column => !filters.stage || filters.stage === column.id)
  const firstCard = board?.table[0] ?? sorted.find(column => column.cards.length)?.cards[0]
  const isList = preferences?.display === 'list'
  const total = isList ? board?.total ?? 0 : displayedColumns.reduce((sum, column) => sum + column.total, 0)
  const filterCount = Object.entries(filters).filter(([key, value]) => key === 'status' ? value !== 'all' : !!value).length
  const canEdit = allowed(access, 'members.edit')
  const canMail = canEdit && allowed(access, 'marketing.manage')
  const textReplies = useRead<Record<string, ReplyState>>(canMail && board?.smsConnected && board.settings.hiddenStages ? salesPath + '/text-replies' : null,
    revision + pollRevision,true)
  const interacting = Boolean(modal || selected || activity || dragging || moving)
  const open: OpenCard = (card, action) => setSelected({ card, action })
  const close = () => { setSelected(null); setActivity(null) }
  useLayoutEffect(() => { if (rail.current) rail.current.scrollLeft = scrollLeft.current }, [board])
  useEffect(() => {
    if (interacting) return
    const poll = () => { if (document.visibilityState === 'visible') setPollRevision(value => value + 1) }
    const interval = window.setInterval(poll, 60_000)
    document.addEventListener('visibilitychange', poll)
    return () => { window.clearInterval(interval); document.removeEventListener('visibilitychange', poll) }
  }, [interacting])

  function updateFilters(next: typeof initialFilters) {
    setFilters(next)
    setPage(1)
    setLimits({})
  }

  async function setPreferences(next: SalesPreferences) {
    if (savingSettings) return
    setSavingSettings(true)
    try {
      const saved = await request<SalesPreferences>(salesPath + '/settings', jsonBody('PUT', next))
      if (!saved.hiddenStages && next.hiddenStages.length) throw new Error('Column visibility is temporarily unavailable. Try again shortly.')
      setSettings(saved)
      if (saved.display === 'board' && saved.hiddenStages?.includes(filters.stage)) {
        updateFilters({ ...filters, stage: '' })
      }
    } finally { setSavingSettings(false) }
  }

  async function adjustPreferences(patch: Partial<SalesPreferences>) {
    if (!preferences) return
    setError(null)
    try { await setPreferences({ ...preferences, ...patch }) }
    catch (issue) { setError(issue instanceof Error ? issue.message : 'Unable to save pipeline settings.') }
  }

  async function move(card: SalesCard, column: SalesColumn) {
    if (!canEdit || !card.movable || !column.manual || card.stage === column.id || moving) return
    setMoving(card.row.key)
    setError(null)
    setNotice('')
    try {
      await saveSalesCard(card, {
        stage: column.id, status: column.id === 'student' ? 'won' : column.id === 'lost' ? 'lost' : 'open', lostReason: card.lostReason,
      })
      setNotice(card.title + ' moved to ' + column.label + '.')
      onChanged()
    } catch (issue) { setError(issue instanceof Error ? issue.message : 'Unable to move this opportunity.') }
    finally { setMoving(null) }
  }

  function openAction(card: SalesCard, action: LeadAction) {
    if (action === 'family' && card.row.familyId) { close(); onOpenFamily(card.row.familyId); return }
    if (action === 'member' && card.row.memberId) { close(); onOpenMember(card.row.memberId); return }
    const options = board ?? activity?.options
    if (!options) return
    setSelected(null)
    setActivity({ card, action, options })
  }

  function clearDrag() { setDragging(null); setOver(null) }
  return <section className="sales-workspace" aria-label="Sales pipeline">
    <div className="sales-top">
      <div><h3>Sales Pipeline</h3>{board && <p>{total.toLocaleString()} {total === 1 ? 'opportunity' : 'opportunities'}</p>}</div>
      <button type="button" className={button} disabled={!preferences || !board || savingSettings} onClick={() => setModal('settings')}><Settings2 size={16} />Pipeline settings</button>
    </div>
    <div className="sales-toolbar">
      <label className="sales-search"><Search size={17} aria-hidden="true" /><span className="sr-only">Search opportunities</span>
        <input type="search" placeholder="Search opportunities" value={searchInput} onChange={e => { setPage(1); setLimits({}); setSearch(e.target.value) }} />
      </label>
      <label><span className="sr-only">Opportunity status</span><select className={input} value={filters.status}
        onChange={e => updateFilters({ ...filters, status: e.target.value })}>
        <option value="all">All opportunities</option>{Object.entries(salesStatuses).map(([key, label]) =>
          <option key={key} value={key}>{label} opportunities</option>)}
      </select></label>
      <button type="button" className={button} disabled={!board} onClick={() => { setDraft(filters); setModal('filters') }}>
        <SlidersHorizontal size={16} />Advanced filters{filterCount > 0 ? ' (' + filterCount + ')' : ''}
      </button>
      <label className="sales-sort"><ArrowDownWideNarrow size={17} aria-hidden="true" /><span className="sr-only">Sort opportunities</span>
        <select className={input} disabled={!preferences || savingSettings} value={preferences?.sort ?? 'created_desc'} onChange={e => {
          setPage(1)
          void adjustPreferences({ sort: e.target.value as SalesPreferences['sort'] })
        }}>
          {Object.entries(salesSorts).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      <div className="sales-board-views" role="group" aria-label="Pipeline layout">
        <button type="button" title="Board" className={button} aria-pressed={!isList} disabled={!preferences || savingSettings}
          onClick={() => void adjustPreferences({ display: 'board' })}><Columns3 size={17} />Board</button>
        <button type="button" title="List" className={button} aria-pressed={isList} disabled={!preferences || savingSettings}
          onClick={() => void adjustPreferences({ display: 'list' })}><List size={17} />List</button>
      </div>
    </div>
    <ErrorNotice message={data.error} onRetry={onChanged} />
    <ErrorNotice message={error} />
    {textReplies.error && <ErrorNotice message="Text reply indicators are temporarily unavailable." />}
    {notice && <p role="status" className="sales-notice">{notice}</p>}
    {data.loading && !board && <Loading label="Loading the sales pipeline…" />}
    {board && preferences && (isList ? <div className="sales-list">
      {board.table.length ? <>
        <table><thead><tr><th>Opportunity name</th><th>Stage</th><th>Status</th><th>Source</th><th>Owner</th><th>Next appointment</th></tr></thead>
          <tbody>{board.table.map(card => <tr key={card.row.key}>
            <td><div className="sales-card-heading"><button className="sales-card-title" onClick={() => open(card, 'details')}>{card.title}</button>
              <SalesIndicators card={card} textReply={textReplies.data?.[card.row.key]} />
              <KinOrigin origin={card.kinOrigin} /></div>
              <KinMatch match={card.kinMatch} />
              {card.startDate && <div>Start date · {pipelineDate(card.startDate)}</div>}
            </td>
            <td>{sorted.find(column => column.id === card.stage)?.label}</td><td>{salesStatuses[card.status]} <PaymentFlag card={card} /></td>
            <td>{card.source}</td><td>{card.row.ownerName || 'Unassigned'}</td>
            <td>{card.appointment ? <button className="sales-card-title" onClick={() => open(card, 'appointment')}>{appointmentLabel(card.appointment)}</button> : '—'}</td>
          </tr>)}</tbody>
        </table>
        <div className="sales-page">
          <button type="button" className={button} disabled={page <= 1} onClick={() => setPage(n => n - 1)}>Previous</button>
          <span>Page {page} of {Math.max(1, board.totalPages)}</span>
          <button type="button" className={button} disabled={page >= board.totalPages} onClick={() => setPage(n => n + 1)}>Next</button>
        </div>
      </> : <Empty>No opportunities match these filters.</Empty>}
    </div> : !visibleColumns.length ? <Empty>Show columns in Pipeline settings to use the board.</Empty> : <div className="sales-board-shell">
      <div className="sales-board-nav" role="group" aria-label="Scroll stages">
        <button type="button" className={button} aria-label="Scroll stages left" onClick={() => rail.current?.scrollBy({ left: -540, behavior: 'smooth' })}><ChevronLeft size={18} /></button>
        <button type="button" className={button} aria-label="Scroll stages right" onClick={() => rail.current?.scrollBy({ left: 540, behavior: 'smooth' })}><ChevronRight size={18} /></button>
      </div>
      <div ref={rail} className="sales-board" tabIndex={0} aria-label="Pipeline stages" data-color={preferences.color}
        onScroll={e => { scrollLeft.current = e.currentTarget.scrollLeft }}>
        {displayedColumns.map((column, index) => {
          const collapsed = preferences.collapsed.includes(column.id)
          return <section key={column.id} className="sales-column" data-stage={column.id} data-collapsed={collapsed}
            data-drop={over === column.id} data-tone={index % 5} aria-label={column.label}
            onDragOver={e => {
              if (!dragging || !column.manual || dragging.stage === column.id || moving) return
              e.preventDefault()
              e.dataTransfer.dropEffect = 'move'
              setOver(column.id)
            }}
            onDragLeave={e => { if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setOver(null) }}
            onDrop={e => {
              e.preventDefault()
              if (dragging) void move(dragging, column)
              clearDrag()
            }}>
            <button className="sales-column-header" type="button" aria-expanded={!collapsed}
              aria-label={(collapsed ? 'Expand ' : 'Collapse ') + column.label} disabled={savingSettings}
              onClick={() => void adjustPreferences({ collapsed: collapsed ? preferences.collapsed.filter(id => id !== column.id) : [...preferences.collapsed, column.id] })}>
              <span className="sales-stage-name"><i aria-hidden="true" />{column.label}</span><span className="sales-count">{column.total.toLocaleString()}</span>
            </button>
            {!collapsed && <div className="sales-lane-cards">
              {column.cards.map(card => <LeadCard key={card.row.key} card={card} settings={preferences} open={open} draggable={canEdit && card.movable}
                disabled={moving === card.row.key} startDrag={() => setDragging(card)} endDrag={clearDrag}
                textReply={textReplies.data?.[card.row.key]} />)}
              {column.total === 0 && <p className="sales-lane-empty">No opportunities</p>}
              {column.cards.length < Math.min(column.total, 500) && <button type="button" className={button}
                onClick={() => setLimits(previous => ({ ...previous, [column.id]: column.cards.length + boardPageSize }))}>Show more</button>}
              {column.total > 500 && column.cards.length >= 500 && <button type="button" className={button} onClick={() => {
                updateFilters({ ...filters, stage: column.id }); void adjustPreferences({ display: 'list' })
              }}>View all in list</button>}
            </div>}
          </section>
        })}
      </div>
    </div>)}
    {modal === 'filters' && board && <Dialog title="Advanced filters" onClose={() => setModal(null)}>
      <form className="space-y-5" onSubmit={e => { e.preventDefault(); updateFilters(draft); setModal(null) }}>
        <div className="sales-field-grid">
          <label>Status<select className={input} value={draft.status} onChange={e => setDraft({ ...draft, status: e.target.value })}>
            <option value="all">All statuses</option>{Object.entries(salesStatuses).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select></label>
          <label>Stage<select className={input} value={draft.stage} onChange={e => setDraft({ ...draft, stage: e.target.value })}>
            <option value="">All stages</option>{(isList ? sorted : visibleColumns).map(column => <option key={column.id} value={column.id}>{column.label}</option>)}
          </select></label>
          <label>Owner<select className={input} value={draft.owner} onChange={e => setDraft({ ...draft, owner: e.target.value })}>
            <option value="">All owners</option><option value="me">My opportunities</option><option value="unassigned">Unassigned</option>
            {board.owners.map(owner => <option key={owner.id} value={owner.id}>{owner.name}</option>)}
          </select></label>
          <label>Source<select className={input} value={draft.source} onChange={e => setDraft({ ...draft, source: e.target.value })}>
            <option value="">All sources</option>{board.sources.map(source => <option key={source}>{source}</option>)}
          </select></label>
          <label>Tag<select className={input} value={draft.tag} onChange={e => setDraft({ ...draft, tag: e.target.value })}>
            <option value="">All tags</option>{board.tags.map(tag => <option key={tag}>{tag}</option>)}
          </select></label>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={button} onClick={() => setDraft({ ...initialFilters, status: 'all' })}>Clear all</button>
          <button type="button" className={button} onClick={() => setModal(null)}>Cancel</button>
          <button type="submit" className={primary}>Apply filters</button>
        </div>
      </form>
    </Dialog>}
    {modal === 'settings' && board && preferences && <LeadSalesSettings settings={preferences} columns={sorted} preview={firstCard}
      save={setPreferences} close={() => setModal(null)} />}
    {selected && board && (selected.action === 'texts'
      ? <LeadSalesTexts card={selected.card} connected={board.smsConnected} close={close} onChanged={onChanged}
        mayText={canMail && !!selected.card.row.phone && !(selected.card.row.identityReview ?? selected.card.row.review) && !archivedFamily(selected.card.row)}
        openEmail={canMail && contactTarget(selected.card.row) && !selected.card.row.review && !archivedFamily(selected.card.row)
          ? () => openAction(selected.card, 'email') : undefined} />
      : <LeadCardDialog key={selected.action} card={selected.card} mode={selected.action} board={board} access={access} onClose={close}
        onNavigate={action => open(selected.card, action)} onAction={action => openAction(selected.card, action)} onSave={async patch => {
          await saveSalesCard(selected.card, patch)
          setNotice(patch.appointment ? 'Appointment updated in KIN.' : 'Opportunity updated.')
          close()
          onChanged()
        }} />)}
    {activity && <PipelineDialog key={activity.card.row.key + '-' + activity.action} {...props}
      row={activity.card.row} action={activity.action} options={activity.options}
      onSelect={(_row, action) => openAction(activity.card, action)} onClose={close}
      onRefresh={onChanged} onSaved={() => { close(); onChanged() }} />}
  </section>
}
