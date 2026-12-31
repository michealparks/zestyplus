import {
	Fn,
	color,
	exp,
	float,
	mix,
	mx_noise_float,
	output,
	positionView,
	positionWorld,
	positionWorldDirection,
	smoothstep,
	time,
	vec3,
	vec4,
} from 'three/tsl'
import type Node from 'three/src/nodes/core/Node.js'
import { lightDirection } from './underwater'

// ---- Absorption ----
// Water soaks up red light fastest, then green, then blue. Light from the
// surface loses its red on the way down to a fish, and again on the way from
// the fish to the camera, so deep or distant fish turn blue-green and dim
// rather than simply fading into the water colour.

/** How quickly each colour is absorbed, per unit of water. */
const extinction = vec3(0.06, 0.028, 0.022)
/** Clear water in front of the camera before absorption starts. */
const clearDistance = 4
/** Roughly where the surface is (world y). */
const surfaceY = 14
/** How much of the light's trip down from the surface counts. */
const depthDarkening = 0.35
/** Everything blends fully into the water between these distances. */
const fadeStart = 45
const fadeEnd = 70

/**
 * Use as `scene.fogNode`. `water` is the colour behind everything at each
 * pixel, which distant things fade into.
 */
export const absorptionFog = (water: Node<'vec3'>) =>
	Fn(() => {
		const distance = positionView.length()
		const below = float(surfaceY).sub(positionWorld.y).max(0)
		const sunlit = exp(extinction.mul(below.mul(depthDarkening)).negate())
		const travelled = distance.sub(clearDistance).max(0)
		const seen = exp(extinction.mul(travelled).negate()).mul(
			smoothstep(fadeStart, fadeEnd, distance).oneMinus()
		)
		return vec4(mix(water, output.rgb.mul(sunlit), seen), output.a)
	})()

// ---- Snell's window ----
// Looking up from underwater, the whole sky squeezes into a bright circle
// overhead. Outside it the surface acts as a mirror, showing the darker water
// below. Its rim ripples with the waves.

/**
 * How far up the window's rim sits, as the height of the line of sight (0 level,
 * 1 straight up). 0.66 is real water: 41° above level.
 */
const windowEdge = 0.66
const windowSoftness = 0.03
/** Sky colour in the middle of the window, and brighter towards its rim. */
const skyCenter = color('#6fbcd8')
const skyRim = color('#cdeef8')
/** Overall window brightness, kept below white so the waves still show. */
const skyBrightness = 0.85
const sunColor = color('#fff3d6')
/** Towards the sun, the same slant as the shafts and shadows. */
const toSun = vec3(...lightDirection.clone().negate().toArray())

/** Use as `scene.backgroundNode`, over the water gradient. */
export const withSnellsWindow = (water: Node<'vec3'>) =>
	Fn(() => {
		// The background is drawn on a sphere round the world origin that never
		// moves, so its own direction is the line of sight, wherever the camera
		// is. (Position minus camera position would drift as the camera moves.)
		const ray = positionWorldDirection
		// Where this line of sight meets the surface, for the waves.
		const surface = ray.xz.div(ray.y.max(0.05))
		const drift = time.mul(0.25)
		const waves = mx_noise_float(vec3(surface.mul(1.5), drift))
			.add(mx_noise_float(vec3(surface.mul(3.7), drift.mul(1.6))).mul(0.5))
			.toVar()
		const height = ray.y.add(waves.mul(0.02))

		const inside = smoothstep(windowEdge, windowEdge + windowSoftness, height)
		// Inside: bluer overhead, whiter near the rim, with the waves focusing
		// and spreading the light into a moving pattern, and the sun's glare.
		const nearRim = smoothstep(windowEdge + 0.2, windowEdge, height)
		const sky = mix(skyCenter, skyRim, nearRim)
			.mul(mix(0.7, 1.15, smoothstep(-0.4, 0.6, waves)))
			.mul(skyBrightness)
		const facing = ray.dot(toSun).max(0)
		const sun = sunColor.mul(
			facing.pow(400).mul(3).add(facing.pow(24).mul(0.35))
		)
		const window = sky.add(sun)

		// Outside, the surface mirrors the deep water: darkest against the rim.
		const mirror = smoothstep(windowEdge - 0.2, windowEdge, height).mul(
			inside.oneMinus()
		)
		return mix(water.mul(mix(1, 0.7, mirror)), window, inside)
	})()
