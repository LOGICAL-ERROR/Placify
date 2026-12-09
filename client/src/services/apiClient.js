import { auth } from '@/config/firebase'

const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:3001'

function notifyAuthExpired(message = 'Your session expired or was revoked. Please sign in again.') {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('placify-auth-expired', { detail: { message } }))
  }
}

export async function apiCall(endpoint, { method = 'GET', body, headers, ...rest } = {}) {
  const user = auth.currentUser
  if (!user) {
    notifyAuthExpired('Authentication required. Please sign in.')
    throw new Error('Not authenticated')
  }

  let token
  try {
    token = await user.getIdToken()
  } catch (err) {
    notifyAuthExpired()
    throw new Error(err?.message || 'Session expired or revoked')
  }

  const doFetch = (idToken) =>
    fetch(`${API_BASE}${endpoint}`, {
      method,
      ...rest,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    })

  let res = await doFetch(token)

  if (res.status === 401) {
    try {
      const freshToken = await user.getIdToken(true)
      res = await doFetch(freshToken)
    } catch {
      notifyAuthExpired()
      throw new Error('Session expired or revoked')
    }

    if (res.status === 401) {
      notifyAuthExpired()
      throw new Error('Session expired or revoked')
    }
  }

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error(err.error || 'Request failed')
  }

  return res.json()
}
