import { formatDisplayTimeFromNumber } from '#lib/time.js'
import { getContext, setContext, untrack } from 'svelte'

const key = Symbol('countdown-context')

/** The clock appears over every scene for this long before midnight. */
const countingMs = 30 * 60_000
/** For the last minute the TVs take over from the clock. */
const finaleMs = 60_000
/** How long the party lasts after midnight. */
const celebratingMs = 2 * 60_000
/** Browsers fire timeouts longer than ~24.8 days straight away. */
const maxTimeoutMs = 24 * 60 * 60_000

interface Context {
	targetTime: number
	/** Milliseconds until midnight; negative while celebrating. */
	remaining: number
	displayTime: string
	displayState: 'idle' | 'counting' | 'finale' | 'celebrating'
	/** True while testing with a made-up midnight. */
	pretend: boolean
	/** Pretends midnight is this many seconds away; negative is after it. */
	jumpTo: (seconds: number) => void
	/** Goes back to counting down to the real New Year. */
	useRealTime: () => void
}

/** The New Year being counted down to, or the one just rung in. */
const getTargetTime = () => {
	const year = new Date().getFullYear()
	const latest = new Date(year, 0, 1).getTime()
	return Date.now() - latest < celebratingMs
		? latest
		: new Date(year + 1, 0, 1).getTime()
}

const getState = (remaining: number): Context['displayState'] => {
	if (remaining > countingMs) return 'idle'
	if (remaining > finaleMs) return 'counting'
	if (remaining > 0) return 'finale'
	if (remaining > -celebratingMs) return 'celebrating'
	return 'idle'
}

export const provideCountdown = () => {
	let targetTime = $state(-1)
	let remaining = $state(0)
	let displayState = $state<Context['displayState']>('idle')
	const displayTime = $derived(formatDisplayTimeFromNumber(remaining))

	let pretend = $state(false)

	let frame = 0
	let timeout = 0

	const stop = () => {
		cancelAnimationFrame(frame)
		clearTimeout(timeout)
	}

	const tick = () => {
		const left = targetTime - Date.now()
		remaining = left
		displayState = getState(left)

		if (displayState !== 'idle') {
			frame = requestAnimationFrame(tick)
			return
		}

		// The party is over: wait for the next one
		if (left <= 0) {
			useRealTime()
			return
		}

		const wait = Math.max(left - countingMs, 0)
		timeout = window.setTimeout(tick, Math.min(wait, maxTimeoutMs))
	}

	const jumpTo = (seconds: number) => {
		stop()
		pretend = true
		targetTime = Date.now() + seconds * 1000
		tick()
	}

	const useRealTime = () => {
		stop()
		pretend = false
		targetTime = getTargetTime()
		tick()
	}

	$effect(() => {
		untrack(() => {
			// In development, `?countdown=70` rings in the New Year in 70 seconds
			const seconds = import.meta.env.DEV
				? new URLSearchParams(location.search).get('countdown')
				: null
			if (seconds) jumpTo(Number(seconds))
			else useRealTime()
		})

		return stop
	})

	setContext<Context>(key, {
		get targetTime() {
			return targetTime
		},
		get remaining() {
			return remaining
		},
		get displayTime() {
			return displayTime
		},
		get displayState() {
			return displayState
		},
		get pretend() {
			return pretend
		},
		jumpTo,
		useRealTime,
	})
}

export const useCountdown = (): Context => {
	return getContext<Context>(key)
}
