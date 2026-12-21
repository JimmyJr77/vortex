import { salesStages } from './leadSalesStages.js'
import { kinConnection, kinRequest, validKinId } from './leadSalesSms.js'
import { inputError } from './common.js'

export async function mirrorKinStageOrder(access, { stageOrder, hiddenStages }, env = process.env, request = kinRequest) {
  const kin = kinConnection(access.facilityId, env)
  const pipeline = env.LEAD_KIN_PIPELINE_ID?.trim()
  const token = env.LEAD_KIN_LAYOUT_TOKEN?.trim()
  if (!kin || !validKinId(pipeline) || !token || String(access.userId) !== env.LEAD_KIN_LAYOUT_USER_ID?.trim()) return
  const { pipelines } = await request(kin, '/opportunities/pipelines?' + new URLSearchParams({ locationId: kin.locationId }))
  const current = pipelines?.find(item => item.id === pipeline && item.locationId === kin.locationId)?.stages
  const labels = new Map(salesStages.map(stage => [stage.id, stage.label]))
  const existing = new Map(current?.map(stage => [stage.name, stage]) || [])
  const known = new Set(labels.values())
  if (!current?.length || existing.size !== current.length
    || current.some(stage => !known.has(stage.name) || !validKinId(stage.id))) {
    throw inputError('The KIN pipeline has unmatched stage names. Review its stages before syncing their order.', 409)
  }
  const desired = stageOrder.filter(id => existing.has(labels.get(id)) || !hiddenStages.includes(id))
  const ordered = desired.map(id => existing.get(labels.get(id)) || { name: labels.get(id) })
  const positions = current.map(stage => stage.position).sort((a, b) => a - b)
  if (ordered.length === current.length && ordered.every((stage, index) => stage.position === positions[index])) return
  const stages = ordered.map(({ id, name, color, stageWinProbability, showInFunnel, showInPieChart }, index) => ({
    id, name, color, stageWinProbability, showInFunnel, showInPieChart, position: index,
  }))
  await request({ ...kin, token }, '/opportunities/pipelines/' + pipeline,
    { stages }, { method: 'PUT' })
}
