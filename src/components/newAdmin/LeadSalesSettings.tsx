import { useState } from 'react'
import { ArrowDown, ArrowUp } from 'lucide-react'
import { button, Dialog, ErrorNotice, input, primary } from './shared'
import { CardFields } from './LeadSalesCard'
import { salesActions, salesFields, type SalesCard, type SalesColumn, type SalesPreferences } from './leadSalesTypes'

export default function LeadSalesSettings({ settings, columns, preview, save, close }: {
  settings: SalesPreferences; columns: SalesColumn[]; preview?: SalesCard;
  save: (next: SalesPreferences) => Promise<void>; close: () => void;
}) {
  const [draft, setDraft] = useState({ ...settings, hiddenStages: settings.hiddenStages ?? [] })
  const [section, setSection] = useState<'fields' | 'actions' | 'columns'>('fields')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  function update(patch: Partial<SalesPreferences>) { setDraft(value => ({ ...value, ...patch })) }
  function shiftStage(index: number, direction: number) {
    const order = [...draft.stageOrder]
    const swap = index + direction
    if (swap < 0 || swap >= order.length) return
    ;[order[index], order[swap]] = [order[swap], order[index]]
    update({ stageOrder: order })
  }
  async function apply() {
    setSaving(true)
    setError(null)
    try { await save(draft); close() }
    catch (issue) { setError(issue instanceof Error ? issue.message : 'Unable to save your pipeline settings.') }
    finally { setSaving(false) }
  }
  return <Dialog title="Sales pipeline settings" onClose={() => { if (!saving) close() }}>
    <ErrorNotice message={error} />
    <div className="sales-settings">
      <aside className="space-y-4">
        <label>Card layout<select className={input} value={draft.layout} onChange={e => update({ layout: e.target.value as SalesPreferences['layout'] })}>
          <option value="default">Default</option><option value="compact">Compact</option><option value="unlabeled">Unlabeled</option>
        </select></label>
        {preview && <section className="space-y-2">
          <h3 className="text-sm font-semibold">Card preview</h3>
          <div className="sales-card" data-layout={draft.layout}>
            <header><strong>{preview.title}</strong></header><CardFields card={preview} settings={draft} />
          </div>
        </section>}
      </aside>
      <div className="space-y-4">
        <div role="group" className="flex flex-wrap gap-2" aria-label="Pipeline settings sections">
          <button className={button} aria-pressed={section === 'fields'} onClick={() => setSection('fields')}>Fields ({draft.fields.length + 1} of 8)</button>
          <button className={button} aria-pressed={section === 'actions'} onClick={() => setSection('actions')}>Quick actions</button>
          <button className={button} aria-pressed={section === 'columns'} onClick={() => setSection('columns')}>Columns</button>
        </div>
        {section === 'fields' && <fieldset className="sales-setting-options">
          <legend className="sr-only">Card fields</legend>
          <label><input type="checkbox" checked disabled />Opportunity name</label>
          {(Object.keys(salesFields) as SalesPreferences['fields']).map(field => {
            const selected = draft.fields.includes(field)
            return <label key={field}><input type="checkbox" checked={selected} disabled={!selected && draft.fields.length >= 7}
              onChange={() => update({ fields: selected ? draft.fields.filter(value => value !== field) : [...draft.fields, field] })} />{salesFields[field]}</label>
          })}
        </fieldset>}
        {section === 'actions' && <fieldset className="sales-setting-options">
          <legend className="sr-only">Card quick actions</legend>
          {(Object.keys(salesActions) as SalesPreferences['actions']).map(action => {
            const selected = draft.actions.includes(action)
            return <label key={action}><input type="checkbox" checked={selected}
              onChange={() => update({ actions: selected ? draft.actions.filter(value => value !== action) : [...draft.actions, action] })} />{salesActions[action]}</label>
          })}
        </fieldset>}
        {section === 'columns' && <>
          <label>Stage display colors<select className={input} value={draft.color} onChange={e => update({ color: e.target.value as SalesPreferences['color'] })}>
            <option value="none">Default (no color)</option><option value="dot">Colored dot</option><option value="tint">Background tint</option>
          </select></label>
          <ol className="sales-stage-settings" aria-label="Column visibility and order">
            {draft.stageOrder.map((id, index) => {
              const stage = columns.find(column => column.id === id)
              if (!stage) return null
              const visible = !draft.hiddenStages.includes(id)
              return <li key={id}><label><input type="checkbox" checked={visible} aria-label={'Show ' + stage.label}
                onChange={() => update({ hiddenStages: visible ? [...draft.hiddenStages, id] : draft.hiddenStages.filter(value => value !== id) })} />{stage.label}</label><div>
                <button type="button" className={button} title="Move up" aria-label={'Move ' + stage.label + ' up'}
                  disabled={index === 0} onClick={() => shiftStage(index, -1)}><ArrowUp size={16} /></button>
                <button type="button" className={button} title="Move down" aria-label={'Move ' + stage.label + ' down'}
                  disabled={index === draft.stageOrder.length - 1} onClick={() => shiftStage(index, 1)}><ArrowDown size={16} /></button>
              </div></li>
            })}
          </ol>
        </>}
      </div>
    </div>
    <footer className="mt-5 flex justify-end gap-2">
      <button type="button" className={button} disabled={saving} onClick={close}>Cancel</button>
      <button type="button" className={primary} disabled={saving} onClick={() => void apply()}>{saving ? 'Saving…' : 'Apply settings'}</button>
    </footer>
  </Dialog>
}
