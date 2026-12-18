import { useEffect, useState } from 'react'
import { adminApiRequest, getAdminToken } from '../../utils/api'
import { ReadRequestError, retryRead } from './readRetry'

export interface Access { isMasterAdmin: boolean; permissions: string[] }
export interface Page<T> { rows: T[]; total: number; page: number; pageSize: number; totalPages: number }
export interface BillingTarget { familyId: number; memberId: number | null }
export function allowed(access: Access, permission: string) { return access.isMasterAdmin || access.permissions.includes(permission) }

export async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await adminApiRequest(path, options)
  const body = await response.json().catch(() => null)
  if (!response.ok || body?.success === false) {
    const retryAfter = response.headers.get('Retry-After')
    const retryAfterMs = retryAfter == null ? 0 : /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now()
    throw new ReadRequestError(body?.message || `Request failed (${response.status}). Please retry.`, response.status,
      Number.isFinite(retryAfterMs) ? Math.min(30_000, Math.max(0, retryAfterMs)) : 0)
  }
  return body?.data as T
}

// Share only in-flight reads, including StrictMode mounts. No stale account data is cached.
type PendingRead = { task: Promise<unknown>; controller: AbortController; viewers: number }
const pendingReads = new Map<string, PendingRead>()
const dashboardPaths = ['/api/admin/new-admin/lead-conversion-trend', '/api/admin/new-admin/enrollment-trend', '/api/admin/new-admin/billing-dashboard']
const refreshPaths = new Set<string>()
export function refreshDashboardSummaries() { dashboardPaths.forEach(path => refreshPaths.add(path)) }
function read<T>(path: string, revision: number) {
  const key = `${getAdminToken() ?? ''}:${revision}:${path}`
  let pending = pendingReads.get(key)
  if (!pending) {
    const controller = new AbortController()
    const entry: PendingRead = { controller, viewers: 0, task: Promise.resolve() }
    const requestPath = refreshPaths.delete(path.split('?')[0]) ? `${path}${path.includes('?') ? '&' : '?'}refresh=1` : path
    entry.task = retryRead(() => request<T>(requestPath, { signal: controller.signal }), controller.signal)
      .finally(() => { if (pendingReads.get(key) === entry) pendingReads.delete(key) })
    pendingReads.set(key, entry)
    pending = entry
  }
  const entry = pending
  entry.viewers++
  return { task: entry.task as Promise<T>, release: () => {
    entry.viewers--
    // StrictMode immediately subscribes again after its cleanup pass.
    queueMicrotask(() => {
      if (entry.viewers === 0) {
        if (pendingReads.get(key) === entry) pendingReads.delete(key)
        entry.controller.abort()
      }
    })
  } }
}

export function useRead<T>(path: string | null, revision = 0, retainData = false) {
  const [state, setState] = useState<{ path: string | null; data: T | null; error: string | null; loading: boolean }>({ path: null, data: null, error: null, loading: false })
  useEffect(() => {
    if (!path) return
    let active = true
    setState(previous => ({ path, data: retainData && previous.path===path ? previous.data : null, error: null, loading: true }))
    const pending = read<T>(path, revision)
    void pending.task.then(
      data => { if (active) setState({ path, data, error: null, loading: false }) },
      error => { if (active) setState(previous => ({
        path, data: retainData && previous.path===path ? previous.data : null,
        error: error instanceof Error ? error.message : 'Unable to load data.', loading: false,
      })) },
    )
    return () => { active = false; pending.release() }
  }, [path, revision, retainData])
  return state.path === path ? state : { path, data: null, error: null, loading: Boolean(path) }
}

export function useSearch(value: string) {
  const [search, setSearch] = useState(value)
  useEffect(() => { const timer = window.setTimeout(() => setSearch(value.trim()), 250); return () => window.clearTimeout(timer) }, [value])
  return search
}
