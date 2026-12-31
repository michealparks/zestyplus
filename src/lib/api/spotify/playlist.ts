import { spotifyFetch } from './auth.svelte'

export interface PlaylistDetails {
	tracks: {
		items: { track: { name: string; duration_ms: number } }[]
	}
}

// https://api.spotify.com/v1/playlists/{playlist_id}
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

		return response.json()
	} catch (error) {
		console.error(error)
	}
}
