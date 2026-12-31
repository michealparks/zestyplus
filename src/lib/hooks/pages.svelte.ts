import { afterNavigate, goto, onNavigate, preloadCode } from '$app/navigation'
import { resolve } from '$app/paths'
import type { RouteId } from '$app/types'
import { shuffle } from '../array'
import { modules } from '../../modules'
import omit from '../excludePages'
import { useCountdown } from './useCountdown.svelte'
import { useTrack } from './track.svelte'
import { useAnalyser } from '../analyser.svelte'
import { fallbackEveryMs, nextCut } from '../pageCuts'

export const pages = [
	...new Set(
		Object.keys(modules)
			.map((path) => path.split('/')[3])
			.filter((path) => path !== undefined && !path.startsWith('+'))
			.filter((path) => !omit.includes(path))
	),
]
shuffle(pages)

/** The route `direction` steps away from `pathname` in the page cycle. */
const getAdjacentRoute = (pathname: string, direction: 1 | -1) => {
	if (pages.length === 0) return

	const currentIndex = pages.indexOf(pathname.replace('/is/', ''))

	// From a page outside the cycle (excluded pages, or /is itself),
	// start at the first page going forward or the last going back.
	const nextIndex =
		currentIndex === -1
			? direction === 1
				? 0
				: pages.length - 1
			: (currentIndex + direction + pages.length) % pages.length

	return `/is/${pages[nextIndex]}` as RouteId
}

export const transitionPage = (direction: 1 | -1) => {
	const route = getAdjacentRoute(window.location.pathname, direction)
	if (route) goto(resolve(route))
}

/** Moves to the TVs, from whichever scene is on, for the last minute of the year. */
export const useMidnightFinale = () => {
	const countdown = useCountdown()

	$effect(() => {
		if (countdown.displayState === 'counting') {
			// Get everything the TVs need ahead of time, so they start promptly
			preloadCode('/is/tv')
			fetch('/glb/old_television.glb').catch(() => {
				// the scene will load it itself
			})
		}

		// Only on entering the last minute, so anyone can still wander off
		if (
			countdown.displayState === 'finale' &&
			window.location.pathname !== '/is/tv'
		) {
			goto(resolve('/is/tv'))
		}
	})
}

/** After a switch is due, wait up to this long for a beat to land it on. */
const beatWindowMs = 3000

/**
 * Moves through the pages about twice per song (see `cutPoints`), or every
 * two minutes without Spotify. Any page change, manual or not, resets the
 * plan, and the New Year's party is never interrupted.
 */
export const useSchedulePageCycle = () => {
	const countdown = useCountdown()
	const track = useTrack()
	const analyser = useAnalyser()

	/** When the page last changed, as `Date.now()`. */
	let lastChangeAt = Date.now()
	/** Bumped on every page change, to plan again from there. */
	let changes = $state(0)
	/** A switch that is due and waiting for a beat. */
	let beatID = 0
	let waitingForBeat = false

	const cut = () => {
		waitingForBeat = false
		const { displayState } = countdown
		if (displayState === 'finale' || displayState === 'celebrating') {
			// Don't leave in the middle of the party; plan again from now.
			lastChangeAt = Date.now()
			changes += 1
			return
		}
		transitionPage(-1)
	}

	// Land the switch on a kick or a strong hit if one comes soon.
	const cutOnBeat = () => {
		waitingForBeat = true
		const giveUpAt = performance.now() + beatWindowMs
		const check = () => {
			const beat =
				analyser.kickOnset || (analyser.onset && analyser.onsetStrength > 0.5)
			if (beat || performance.now() >= giveUpAt) cut()
			else beatID = requestAnimationFrame(check)
		}
		check()
	}

	const stopWaitingForBeat = () => {
		cancelAnimationFrame(beatID)
		waitingForBeat = false
	}

	$effect(() => {
		void changes
		const current = track.current
		const { startedAt } = track
		const now = Date.now()

		// A track re-check mustn't cancel a switch that's already due.
		if (waitingForBeat) return

		const at = current?.is_playing
			? // None left in this song: the next song brings new ones.
				nextCut(current.item.duration_ms, startedAt, lastChangeAt, now)
			: Math.max(now, lastChangeAt + fallbackEveryMs)
		if (at === undefined) return

		const timerID = window.setTimeout(cutOnBeat, at - now)
		return () => clearTimeout(timerID)
	})

	$effect(() => stopWaitingForBeat)

	onNavigate(() => {
		stopWaitingForBeat()
		lastChangeAt = Date.now()
		changes += 1
	})

	// Load the code for both neighbouring routes in the background, so the
	// next transition (manual or scheduled) doesn't wait on a chunk download.
	afterNavigate(({ to }) => {
		if (!to) return

		for (const direction of [-1, 1] as const) {
			const route = getAdjacentRoute(to.url.pathname, direction)
			if (route && route !== to.url.pathname) preloadCode(route)
		}
	})
}
