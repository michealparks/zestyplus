import { spotifyFetch } from './auth.svelte'

interface TrackPage {
	/** `track` is null when a song is no longer available. */
	items: { track: { name: string; duration_ms: number } | null }[]
	/** URL of the next page, or null on the last one. */
	next: string | null
}

export interface PlaylistDetails {
	name: string
	tracks: TrackPage
}

/**
 * Fetches a playlist with all of its tracks. Spotify only includes the first
 * 100 with the playlist itself, so the rest are fetched page by page.
 *
 * https://api.spotify.com/v1/playlists/{playlist_id}
 */
export const fetchPlaylistDetails = async (
	playlistID: string
): Promise<PlaylistDetails | undefined> => {
	const url = `https://api.spotify.com/v1/playlists/${playlistID}`

	try {
		// Refreshes the token itself if it has expired.
		const response = await spotifyFetch(url)

		if (!response.ok) {
			console.error(
				`fetchPlaylistDetails: ${response.status} - ${response.statusText}`
			)
			return
		}

		const playlist: PlaylistDetails = await response.json()

		while (playlist.tracks.next) {
			const pageResponse = await spotifyFetch(playlist.tracks.next)

			if (!pageResponse.ok) {
				console.error(
					`fetchPlaylistDetails: ${pageResponse.status} - ${pageResponse.statusText}`
				)
				return
			}

			const page: TrackPage = await pageResponse.json()
			playlist.tracks.items.push(...page.items)
			playlist.tracks.next = page.next
		}

		return playlist
	} catch (error) {
		console.error(error)
	}
}
