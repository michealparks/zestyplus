import { disposeOnUnmount } from '#lib/hooks/disposeOnUnmount.svelte.js'
import {
	AdditiveBlending,
	Color,
	Group,
	Mesh,
	MeshBasicMaterial,
	MeshStandardMaterial,
	RingGeometry,
} from 'three/webgpu'
import { useTask } from '@threlte/core/webgpu'
import { useAnalyser, useTrack } from '#lib'
import { theme } from './theme'

// --- Tuning -------------------------------------------------------------------

/** 33⅓ rpm, in radians per second. */
const PLAYING_SPEED = ((100 / 3) * Math.PI * 2) / 60

/**
 * Tonearm angles (radians around its pivot) that put the needle on the
 * outer groove, the innermost groove, and off the record at rest.
 */
const ARM_OUTER = -0.16
const ARM_INNER = -0.56
const ARM_REST = 0.1
/** How far the arm tilts up when lifted (negative raises the needle). */
const ARM_LIFT = -0.12
/** Cueing: lift, swing over, and drop, in seconds. */
const CUE_LIFT = 0.35
const CUE_SWING = 1.2
const CUE_DROP = 0.45
/** Without Spotify, how long a "side" lasts before the arm starts over. */
const FALLBACK_SIDE = 210

/** How far the record tilts as it turns, like vinyl that isn't flat. */
const WARP = 0.018

/** Spectrum rings on the vinyl, bass at the edge and treble near the label. */
const RING_COUNT = 20
const RING_INNER = 0.4
const RING_OUTER = 0.98
const RING_LOW_HZ = 40
const RING_HIGH_HZ = 10_000
/** Kept light, so the image on the record still shows through. */
const RING_MAX_OPACITY = 0.35

// --- Helpers ------------------------------------------------------------------

const clamp01 = (x: number) => Math.min(1, Math.max(0, x))
const lerp = (a: number, b: number, t: number) => a + (b - a) * t
const easeInOutCubic = (t: number) =>
	t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2
/** Lands with a couple of small bounces, like a needle settling. */
const bounceOut = (t: number) => {
	const n = 7.5625
	const d = 2.75
	if (t < 1 / d) return n * t * t
	if (t < 2 / d) return n * (t -= 1.5 / d) * t + 0.75
	if (t < 2.5 / d) return n * (t -= 2.25 / d) * t + 0.9375
	return n * (t -= 2.625 / d) * t + 0.984375
}

/**
 * Drives the turntable: the record spins at 33⅓ and wobbles like warped
 * vinyl, the tonearm tracks the song (and bounces with the
 * kick), spectrum rings glow on the vinyl, and a power light flashes.
 */
export const useTurntable = (parts: {
	record: Mesh
	warp: Group
	arm: Mesh
}) => {
	const analyser = useAnalyser()
	const track = useTrack()

	// --- Spectrum rings ----------------------------------------------------

	const ringStep = (RING_OUTER - RING_INNER) / RING_COUNT
	const rings = Array.from({ length: RING_COUNT }, (_, k) => {
		const inner = RING_INNER + k * ringStep
		const material = new MeshBasicMaterial({
			color: '#ffe2c4',
			transparent: true,
			opacity: 0,
			blending: AdditiveBlending,
			depthWrite: false,
		})
		// Leave a sliver between rings, so they read as grooves.
		const mesh = new Mesh(
			new RingGeometry(inner, inner + ringStep * 0.75, 96),
			material
		)
		mesh.rotation.x = -Math.PI / 2
		// Just above the vinyl, which is 0.02 thick.
		mesh.position.y = 0.0115
		const t = k / (RING_COUNT - 1)
		// Outermost ring is the bass.
		const hz = RING_HIGH_HZ * (RING_LOW_HZ / RING_HIGH_HZ) ** t
		return { mesh, material, hz }
	})

	// Built in code, so Threlte won't dispose their geometry and materials.
	disposeOnUnmount(...rings.map((ring) => ring.mesh))

	// --- Power light -------------------------------------------------------

	const ledMaterial = new MeshStandardMaterial({
		color: '#200808',
		emissive: new Color(theme.accent),
		emissiveIntensity: 0.15,
	})

	// --- Song position -----------------------------------------------------

	/** performance.now() when the current song (or side) was at 0. */
	let songStart = 0
	/** Length of the current song (or side), in ms. */
	let songLength = FALLBACK_SIDE * 1000
	let songId: string | undefined
	let usingSpotify = false

	const songProgress = () =>
		clamp01((performance.now() - songStart) / songLength)

	// --- Tonearm -----------------------------------------------------------

	type ArmState = 'rest' | 'cueing' | 'playing'
	let armState: ArmState = 'rest'
	let armYaw = ARM_REST
	let armPitch = 0
	let cueTime = 0
	let cueFrom = ARM_REST

	parts.arm.rotation.order = 'YXZ'

	const grooveFor = (progress: number) => lerp(ARM_OUTER, ARM_INNER, progress)

	/** Lift the needle, swing it to where the song is, and drop it. */
	const cue = () => {
		armState = 'cueing'
		cueTime = 0
		cueFrom = armYaw
	}

	// A new Spotify track: sync to it, and re-cue if the song changed.
	$effect(() => {
		const current = track?.current
		if (!current) return
		usingSpotify = true
		songStart = performance.now() - current.progress_ms
		songLength = current.item.duration_ms
		if (current.item.id !== songId) {
			const first = songId === undefined
			songId = current.item.id
			// The very first track is cued once music starts, below.
			if (!first || armState !== 'rest') cue()
		}
	})

	// --- Frame loop --------------------------------------------------------

	let angle = 0
	let time = 0

	useTask((delta) => {
		time += delta

		// A steady 33⅓, like the real thing.
		angle -= PLAYING_SPEED * delta
		parts.record.rotation.y = angle

		// Warp: a tilt that travels around as the record turns.
		parts.warp.rotation.x = WARP * Math.sin(angle)
		parts.warp.rotation.z = WARP * Math.cos(angle)

		// Drop the needle the first time music plays.
		if (armState === 'rest' && analyser.active) {
			if (!usingSpotify)
				songStart = performance.now() + (CUE_LIFT + CUE_SWING + CUE_DROP) * 1000
			cue()
		}

		if (armState === 'cueing') {
			cueTime += delta
			// Aim for where the song will be when the needle lands.
			const target = grooveFor(songProgress())
			if (cueTime < CUE_LIFT) {
				armPitch = ARM_LIFT * easeInOutCubic(cueTime / CUE_LIFT)
			} else if (cueTime < CUE_LIFT + CUE_SWING) {
				const t = (cueTime - CUE_LIFT) / CUE_SWING
				armPitch = ARM_LIFT
				armYaw = lerp(cueFrom, target, easeInOutCubic(t))
			} else if (cueTime < CUE_LIFT + CUE_SWING + CUE_DROP) {
				const t = (cueTime - CUE_LIFT - CUE_SWING) / CUE_DROP
				armYaw = target
				armPitch = ARM_LIFT * (1 - bounceOut(t))
			} else {
				armState = 'playing'
			}
		}

		if (armState === 'playing') {
			const progress = songProgress()
			armYaw = grooveFor(progress)

			// Without Spotify, start the side over once the arm reaches the
			// label. With it, a new track re-cues the arm.
			if (!usingSpotify && progress >= 1) {
				songStart = performance.now() + (CUE_LIFT + CUE_SWING + CUE_DROP) * 1000
				songLength = FALLBACK_SIDE * 1000
				cue()
			}

			// Bounce with the kick: hop up on a hit, plus a little tremble.
			const kick = analyser.kick
			armPitch = -kick * 0.035 + Math.sin(time * 70) * kick * 0.006
		}

		parts.arm.rotation.y = armYaw
		parts.arm.rotation.x = armPitch

		// Rings glow with their frequency band.
		for (const ring of rings) {
			const level = analyser.sampleHz(ring.hz)
			ring.material.opacity = RING_MAX_OPACITY * level ** 1.5
		}

		// Power light: dim on standby, flashing with the kick while playing.
		ledMaterial.emissiveIntensity = analyser.active
			? 0.5 + analyser.kick * 4
			: 0.15
	})

	return { rings, ledMaterial }
}
