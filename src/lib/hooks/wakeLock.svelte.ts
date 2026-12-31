/**
 * Keeps the display from sleeping or locking while the app is fullscreen,
 * like a video player does.
 */
export const provideFullscreenWakeLock = () => {
	$effect(() => {
		// Missing in older browsers and on insecure (non-HTTPS) origins.
		if (!('wakeLock' in navigator)) return

		// Also catches the browser's own fullscreen, where it reports it;
		// `fullscreenElement` only covers `requestFullscreen()`.
		const displayMode = window.matchMedia('(display-mode: fullscreen)')

		let lock: WakeLockSentinel | undefined
		let requesting = false
		let disposed = false

		const shouldLock = () =>
			!disposed &&
			document.visibilityState === 'visible' &&
			(document.fullscreenElement !== null || displayMode.matches)

		const update = async () => {
			if (!shouldLock()) {
				lock?.release()
				lock = undefined
				return
			}

			if (requesting || (lock && !lock.released)) return

			requesting = true
			try {
				lock = await navigator.wakeLock.request('screen')
			} catch (error) {
				// The browser can refuse, e.g. on low battery.
				console.warn('Could not keep the screen awake', error)
			} finally {
				requesting = false
			}

			// Fullscreen may have ended while the request was pending.
			if (!shouldLock()) {
				lock?.release()
				lock = undefined
			}
		}

		update()
		document.addEventListener('fullscreenchange', update)
		// The browser drops the lock whenever the page is hidden, so it has to be
		// requested again on return.
		document.addEventListener('visibilitychange', update)
		displayMode.addEventListener('change', update)

		return () => {
			disposed = true
			document.removeEventListener('fullscreenchange', update)
			document.removeEventListener('visibilitychange', update)
			displayMode.removeEventListener('change', update)
			update()
		}
	})
}
