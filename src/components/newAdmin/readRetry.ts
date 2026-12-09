export class ReadRequestError extends Error {
  constructor(message: string, readonly status: number, readonly retryAfterMs = 0) {
    super(message)
  }
}

const TEMPORARY_STATUS = new Set([408, 429, 500, 502, 503, 504])
function delay(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted()
    const abort = () => { clearTimeout(timer); reject(signal.reason) }
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve() }, ms)
    signal.addEventListener('abort', abort, { once: true })
  })
}

// GET reads only. Mutations are never replayed. Abort when the last viewer leaves.
export async function retryRead<T>(load: () => Promise<T>, signal: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted()
    try { return await load() }
    catch (error) {
      if (signal.aborted || attempt >= 2 || !(error instanceof TypeError
        || error instanceof ReadRequestError && TEMPORARY_STATUS.has(error.status))) throw error
      const backoff = [750, 1500][attempt] + Math.random() * 250
      await delay(Math.max(backoff, error instanceof ReadRequestError ? error.retryAfterMs : 0), signal)
    }
  }
}
