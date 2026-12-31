export interface Token {
	access: string
	refresh: string
	expiresIn: string
	expires: string
	/** When the access token expires, as `Date.now()`; 0 if unknown. */
	expiresAt: number
	save: (nextToken: TokenResponse) => void
	clear: () => void
}

export interface TokenResponse {
	access_token: string
	/** Spotify may leave this out of a refresh; the old one then still works. */
	refresh_token?: string
	expires_in: number | string
}

const save = (nextToken: TokenResponse) => {
	const { access_token, refresh_token, expires_in } = nextToken
	localStorage.setItem('access_token', access_token)
	if (refresh_token) localStorage.setItem('refresh_token', refresh_token)
	localStorage.setItem('expires_in', String(expires_in))

	const expiry = new Date(Date.now() + Number(expires_in) * 1000)
	localStorage.setItem('expires', expiry.toISOString())
}

const clear = () => {
	localStorage.removeItem('access_token')
	localStorage.removeItem('refresh_token')
	localStorage.removeItem('expires_in')
	localStorage.removeItem('expires')
}

// Read from storage every time, so tabs pick up each other's refreshes.
export const token: Token = {
	get access() {
		return localStorage.getItem('access_token') ?? ''
	},
	get refresh() {
		const refresh = localStorage.getItem('refresh_token') ?? ''
		// Older versions could save a missing refresh token as text.
		return refresh === 'undefined' ? '' : refresh
	},
	get expiresIn() {
		return localStorage.getItem('expires_in') ?? ''
	},
	get expires() {
		return localStorage.getItem('expires') ?? ''
	},
	get expiresAt() {
		return Date.parse(token.expires) || 0
	},
	save,
	clear,
}
