import { afterNavigate, goto, onNavigate, preloadCode } from '$app/navigation'
import { resolve } from '$app/paths'
import type { RouteId } from '$app/types'
import { shuffle } from '../array'
import { modules } from '../../modules'
import omit from '../excludePages'
import { useCountdown } from './useCountdown.svelte'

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

export const useSchedulePageCycle = () => {
	const countdown = useCountdown()

	const schedule = (): number => {
		const fiveMinutes = 1000 * 60 * 5
		const thirtySeconds = 1000 * 30
		// five minutes, give or take thirty seconds
		const duration = fiveMinutes + (Math.random() - 0.5) * 2 * thirtySeconds
		return window.setTimeout(() => {
			const { displayState } = countdown
			if (displayState === 'finale' || displayState === 'celebrating') {
				// Don't leave in the middle of the party
				timerID = schedule()
				return
			}
			transitionPage(-1)
		}, duration)
	}

	let timerID = -1

	$effect(() => {
		clearTimeout(timerID)
		timerID = schedule()
		return () => clearTimeout(timerID)
	})

	onNavigate(() => {
		clearTimeout(timerID)
		timerID = schedule()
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
