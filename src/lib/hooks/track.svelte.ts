import { getContext, setContext } from 'svelte'
import { useSpotify } from '#lib/api/spotify/auth.svelte.js'
import {
	type TrackInfo,
	fetchCurrentlyPlayingTrack,
} from '#lib/api/spotify/track.js'
import { fetchPlaylistDetails } from '#lib/api/spotify/playlist.js'

interface Context {
	current: TrackInfo | undefined
	/**
	 * `Date.now()` when the song started, worked out from its progress when it
	 * was fetched. Only meaningful while `current` is set.
	 */
	startedAt: number
}

const key = Symbol('current-track-context')

const fetchPlaylistMetadata = true
/** Re-check at least this often, to catch skips, seeks and pauses. */
const resyncMs = 20_000

export const provideTrack = () => {
	let timerID = 0
	let current = $state.raw<TrackInfo>()
	let startedAt = $state(0)
	let playlistID = $state<string>()

	const fetchTrack = async () => {
		try {
			const response = await fetchCurrentlyPlayingTrack()
			if (response) startedAt = Date.now() - response.progress_ms
			current = response
		} catch {
			current = undefined
		}

		if (current === undefined) {
			timerID = setTimeout(fetchTrack, 3000)
			return
		}

		if (current.context?.type === 'playlist') {
			playlistID = current.context.uri.split(':').at(-1)
		}

		const timeLeft = current.item.duration_ms - current.progress_ms + 1000

		timerID = setTimeout(fetchTrack, Math.min(timeLeft, resyncMs))
	}

	const spotify = useSpotify()

	$effect(() => {
		if (spotify.authState !== 'logged-in') {
			return
		}

		fetchTrack()
		return () => clearTimeout(timerID)
	})

	if (fetchPlaylistMetadata) {
		$effect(() => {
			if (playlistID) {
				fetchPlaylistDetails(playlistID).then((playlist) => {
					if (!playlist) return

					let elapsed = 0

					const results = []
					for (const { track } of playlist.tracks.items) {
						const result = {
							name: track.name,
							startTime: elapsed / 1000 / 60,
						}

						elapsed += track.duration_ms

						results.push(result)
					}

					console.log(results)
				})
			}
		})
	}

	setContext<Context>(key, {
		get current() {
			return current
		},
		get startedAt() {
			return startedAt
		},
	})
}

export const useTrack = (): Context => {
	return getContext<Context>(key)
}
