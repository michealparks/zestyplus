/**
 * A black curtain over the 3D scene, for fading between routes: it covers the
 * old scene before navigating, and lifts once the new one is ready to render.
 */

export const curtainFadeOutMs = 500
export const curtainFadeInMs = 800

// Start covered, so the first scene fades in too.
let covered = $state(true)
let coveredAt = 0

export const curtain = {
	get covered() {
		return covered
	},
}

/** Fade the scene to black; resolves once it's fully covered. */
export const coverScene = () => {
	if (!covered) {
		covered = true
		coveredAt = performance.now()
	}
	const remaining = coveredAt + curtainFadeOutMs - performance.now()
	return new Promise<void>((resolve) =>
		setTimeout(resolve, Math.max(0, remaining))
	)
}

/** Fade the scene back in. */
export const revealScene = () => {
	covered = false
}
