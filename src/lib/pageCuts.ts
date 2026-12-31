/**
 * When to switch visualisations during a song, aiming for about two per song.
 * All times are in milliseconds from the start of the song.
 */

const second = 1000
const minute = 60 * second

/** The first switch lands this far into every song, just past the intro. */
export const firstCutMs = 30 * second
/** The second switch, as a fraction of the song. */
export const secondCutFraction = 0.6
/** Songs shorter than this only get one switch. */
export const shortSongMs = 50 * second
/** Songs longer than this switch every `longSongEveryMs` instead. */
export const longSongMs = 5 * minute
export const longSongEveryMs = 3 * minute
/** Without Spotify (or while it's paused), switch this often. */
export const fallbackEveryMs = 2 * minute
/**
 * A switch this soon after the last one, or after a manual page change, is
 * skipped, so no scene flashes by.
 */
export const minGapMs = 30 * second

export const cutPoints = (durationMs: number): number[] => {
	// One switch: past the intro, or earlier if the song is very short.
	if (durationMs < shortSongMs) {
		return [Math.min(firstCutMs, durationMs * secondCutFraction)]
	}

	if (durationMs > longSongMs) {
		const cuts: number[] = []
		for (let at = firstCutMs; at < durationMs; at += longSongEveryMs) {
			cuts.push(at)
		}
		return cuts
	}

	const second = durationMs * secondCutFraction
	return second - firstCutMs >= minGapMs ? [firstCutMs, second] : [firstCutMs]
}

/**
 * The time (as `Date.now()`) of the next switch for a song that started at
 * `startedAt`, at least `minGapMs` after `lastChangeAt`; or undefined if none
 * is left in this song.
 */
export const nextCut = (
	durationMs: number,
	startedAt: number,
	lastChangeAt: number,
	now: number
) => {
	for (const cut of cutPoints(durationMs)) {
		const at = startedAt + cut
		if (at > now && at - lastChangeAt >= minGapMs) return at
	}
}
