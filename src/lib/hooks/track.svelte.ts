import { getContext, setContext } from 'svelte'
import { useSpotify } from '#lib/api/spotify/auth.svelte.js'
import {
	type TrackInfo,
	fetchCurrentlyPlayingTrack,
} from '#lib/api/spotify/track.js'
import {
	type PlaylistDetails,
	fetchPlaylistDetails,
} from '#lib/api/spotify/playlist.js'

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
/** The hour (0-23) the logged playlist schedule starts at. */
const scheduleStartHour = 19

/** Lists when each song would start, one per line. */
const formatSchedule = ({ name, tracks }: PlaylistDetails) => {
	let startTime = new Date().setHours(scheduleStartHour, 0, 0, 0)
	const lines = [name]

	for (const { track } of tracks.items) {
		if (!track) continue

		const time = new Date(startTime).toLocaleTimeString('en-US', {
			hour: 'numeric',
			minute: '2-digit',
		})
		lines.push(`${time.padStart(8)}  ${track.name}`)
		startTime += track.duration_ms
	}

	return lines.join('\n')
}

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

					console.log(formatSchedule(playlist))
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
