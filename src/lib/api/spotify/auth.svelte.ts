import { getContext, setContext } from 'svelte'
import { goto } from '$app/navigation'
import {
	authorizationEndpoint,
	tokenEndpoint,
	clientId,
	scope,
	redirectUrl,
} from './env'
import { token, type Token } from './token'

const sha256 = async (plain: string) => {
	const encoder = new TextEncoder()
	const data = encoder.encode(plain)
	return window.crypto.subtle.digest('SHA-256', data)
}

const base64encode = (input: ArrayBuffer) => {
	return btoa(String.fromCharCode(...new Uint8Array(input)))
		.replace(/=/g, '')
		.replace(/\+/g, '-')
		.replace(/\//g, '_')
}

const generateRandomString = (length: number) => {
	const possible =
		'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
	const values = crypto.getRandomValues(new Uint8Array(length))
	return values.reduce((acc, x) => acc + possible[x % possible.length], '')
}

const RETURN_PATH_KEY = 'spotify_return_path'

const redirectToSpotifyAuthorize = async () => {
	const codeVerifier = generateRandomString(64)

	const hashed = await sha256(codeVerifier)
	const codeChallenge = base64encode(hashed)

	const authUrl = new URL(authorizationEndpoint)

	window.localStorage.setItem('code_verifier', codeVerifier)
	// The callback lands on the redirect URL (`/`), so remember where to return.
	window.sessionStorage.setItem(RETURN_PATH_KEY, window.location.pathname)

	const params = {
		response_type: 'code',
		client_id: clientId,
		scope,
		code_challenge_method: 'S256',
		code_challenge: codeChallenge,
		redirect_uri: redirectUrl,
	}

	authUrl.search = new URLSearchParams(params).toString()

	// Redirect the user to the authorization server for login
	window.location.href = authUrl.toString()
}

type AuthState = 'pending' | 'logged-in' | 'logged-out' | 'error'

let authState = $state<AuthState>('pending')

const signOut = () => {
	token.clear()
	authState = 'logged-out'
}

/** Exchanges the code from Spotify's redirect for tokens. */
const getToken = async (code: string): Promise<boolean> => {
	const code_verifier = localStorage.getItem('code_verifier')

	try {
		const response = await fetch(tokenEndpoint, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({
				client_id: clientId,
				grant_type: 'authorization_code',
				code: code,
				redirect_uri: redirectUrl ?? '',
				code_verifier: code_verifier ?? '',
			}),
		})
		if (!response.ok) return false
		token.save(await response.json())
		return true
	} catch {
		return false
	}
}

/**
 * `ok`: there's a fresh access token. `invalid`: Spotify rejected the refresh
 * token, so the user has to connect again. `unreachable`: try again later.
 */
type RefreshResult = 'ok' | 'invalid' | 'unreachable'

/** Refresh this long before the access token expires. */
const refreshAheadMs = 5 * 60 * 1000
/** After a failed refresh, try again this often. */
const refreshRetryMs = 30 * 1000

const expiresWithin = (ms: number) =>
	token.expiresAt === 0 || token.expiresAt - Date.now() < ms

let refreshing: Promise<RefreshResult> | undefined

const runRefresh = async (stale: string): Promise<RefreshResult> => {
	// Another tab may have refreshed while this one waited for the lock.
	if (token.access !== stale && !expiresWithin(refreshAheadMs)) return 'ok'

	const refresh = token.refresh
	if (!refresh) return 'invalid'

	let response: Response
	try {
		response = await fetch(tokenEndpoint, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({
				client_id: clientId,
				grant_type: 'refresh_token',
				refresh_token: refresh,
			}),
		})
	} catch {
		return 'unreachable'
	}

	if (response.ok) {
		try {
			token.save(await response.json())
			return 'ok'
		} catch {
			return 'unreachable'
		}
	}

	// 400 is a revoked or already-used refresh token; anything else (rate
	// limits, outages) may pass.
	return response.status === 400 ? 'invalid' : 'unreachable'
}

/**
 * Gets a new access token. Only one refresh runs at a time, across every open
 * tab: Spotify replaces the refresh token each time, so a second refresh with
 * the old one would be rejected and sign the user out.
 */
const refreshAccessToken = (): Promise<RefreshResult> => {
	if (refreshing) return refreshing

	const stale = token.access
	const run = () => runRefresh(stale)
	const pending = navigator.locks
		? navigator.locks.request('spotify-token-refresh', run)
		: run()

	refreshing = pending
		.then((result) => {
			if (result === 'invalid') signOut()
			else scheduleRefresh(result === 'ok' ? undefined : refreshRetryMs)
			return result
		})
		.finally(() => {
			refreshing = undefined
		})
	return refreshing
}

let refreshTimer = 0

/** Refreshes ahead of expiry, or after `inMs` if given. */
const scheduleRefresh = (inMs?: number) => {
	clearTimeout(refreshTimer)
	if (!token.refresh) return
	const wait =
		inMs ?? Math.max(0, token.expiresAt - refreshAheadMs - Date.now())
	refreshTimer = window.setTimeout(() => void refreshAccessToken(), wait)
}

/**
 * Fetches from the Spotify API with the current access token, refreshing it
 * first if it's about to expire, and once more if Spotify still says it has.
 */
export const spotifyFetch = async (url: string, init: RequestInit = {}) => {
	if (expiresWithin(60 * 1000)) await refreshAccessToken()

	const send = () =>
		fetch(url, {
			...init,
			headers: {
				...init.headers,
				Authorization: `Bearer ${token.access}`,
			},
		})

	const response = await send()
	if (response.status !== 401) return response

	const result = await refreshAccessToken()
	return result === 'ok' ? send() : response
}

const sleep = async (ms: number) =>
	new Promise((resolve) => {
		setTimeout(resolve, ms)
	})

/**
 * Finishes a sign-in redirect if there is one, then checks the saved session
 * works. While Spotify can't be reached it keeps trying rather than giving up,
 * so a brief outage (or a laptop waking up offline) doesn't sign anyone out.
 */
const startSession = async (): Promise<AuthState> => {
	const args = new URLSearchParams(window.location.search)
	const code = args.get('code')

	if (code) {
		const ok = await getToken(code)

		// Remove code from URL so we can refresh correctly.
		const url = new URL(window.location.href)
		url.searchParams.delete('code')
		const updatedUrl = url.search ? url.href : url.href.replace('?', '')
		window.history.replaceState({}, document.title, updatedUrl)

		if (!ok) return 'logged-out'

		const returnPath = sessionStorage.getItem(RETURN_PATH_KEY)
		sessionStorage.removeItem(RETURN_PATH_KEY)

		if (returnPath && returnPath !== window.location.pathname) {
			// eslint-disable-next-line svelte/no-navigation-without-resolve -- path came from this app
			void goto(returnPath, { replaceState: true })
		}
	}

	for (let attempt = 0; ; attempt += 1) {
		if (!token.access && !token.refresh) return 'logged-out'

		try {
			const response = await spotifyFetch('https://api.spotify.com/v1/me')
			if (response.ok) return 'logged-in'
			// Signed out by a rejected refresh token.
			if (authState === 'logged-out') return 'logged-out'
			// This account isn't allowed to use the app; retrying won't help.
			if (response.status === 403) return 'error'
		} catch {
			// Offline: wait and try again.
		}

		await sleep(Math.min(30_000, 2000 * 2 ** attempt))
	}
}

// Click handlers
export const login = () => {
	return redirectToSpotifyAuthorize()
}

export const logout = async () => {
	token.clear()
	localStorage.removeItem('code_verifier')
	window.location.href = redirectUrl
}

const key = Symbol('spotify-context-key')

interface Context {
	token: Token
	login: () => Promise<void>
	logout: () => Promise<void>
	authState: AuthState
}

export const provideSpotify = () => {
	$effect(() => {
		let cancelled = false
		startSession().then((state) => {
			if (cancelled) return
			authState = state
			if (state === 'logged-in') scheduleRefresh()
		})

		// Timers stall while a laptop sleeps or a tab is hidden, so check
		// again whenever the page comes back.
		const check = () => {
			if (authState !== 'logged-in') return
			if (expiresWithin(refreshAheadMs)) void refreshAccessToken()
			else scheduleRefresh()
		}
		const onVisibility = () => {
			if (document.visibilityState === 'visible') check()
		}
		document.addEventListener('visibilitychange', onVisibility)
		window.addEventListener('online', check)

		return () => {
			cancelled = true
			clearTimeout(refreshTimer)
			document.removeEventListener('visibilitychange', onVisibility)
			window.removeEventListener('online', check)
		}
	})

	const context: Context = {
		token,
		login,
		logout,
		get authState() {
			return authState
		},
	}

	setContext<Context>(key, context)

	return context
}

export const useSpotify = (): Context => {
	return getContext<Context>(key)
}
