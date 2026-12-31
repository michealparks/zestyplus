import {
	Matrix3,
	Vector2,
	Vector3,
	type Camera,
	type Scene,
	type PerspectiveCamera,
} from 'three/webgpu'
import {
	Fn,
	Loop,
	color,
	convertToTexture,
	dot,
	exp,
	float,
	interleavedGradientNoise,
	mx_noise_float,
	pass,
	perspectiveDepthToViewZ,
	screenCoordinate,
	screenUV,
	smoothstep,
	time,
	uniform,
	vec2,
	vec3,
	vec4,
} from 'three/tsl'
import { dof } from 'three/addons/tsl/display/DepthOfFieldNode.js'
import { fxaa } from 'three/addons/tsl/display/FXAANode.js'
import type Node from 'three/src/nodes/core/Node.js'
import type { PostProcessingOutput } from '#lib/hooks/postprocessing.svelte.js'

// Underwater effects over the finished scene, in this order:
//
// - Shimmer: the whole picture wobbles very slightly, as if seen through
//   moving water. The scene is sampled through it, so it applies to
//   everything below.
// - Light shafts: beams slanting down from the surface. Each pixel steps along
//   its line of sight through the water, as far as the fish or open water it
//   lands on, adding up light from the beams it crosses. A nearby fish leaves
//   little water in front of it, so the shafts fall behind it and glow most
//   against the open water.
// - Depth of field: like a real underwater camera, the nearest and farthest
//   things are slightly soft. The drifting specks by the lens show it most.

// ---- Tuning ----
/** How far the shimmer moves the picture, as a fraction of its height. */
const shimmerAmount = 0.0022
/** How fine the shimmer's ripples are, and how fast they move. */
const shimmerScale = 5
const shimmerSpeed = 0.35

/**
 * Light comes down from the surface, slanting a little. The sun's shadows
 * fall the same way.
 */
export const lightDirection = new Vector3(-0.25, -1, -0.15).normalize()
/** Linear brightness of the beams at rest; the music adds up to `shaftSwell`
 * times as much again. */
const shaftStrength = 0.05
const shaftSwell = 1.6
const shaftColor = color('#bdf1ff')
/** Width of the beams: smaller is wider. */
const shaftScale = 0.22
/**
 * Distance in sharp focus, and how far either side things go fully soft. The
 * blur grows steadily away from the focus, with no fully sharp band, so the
 * range is wide: the swimming fish stay crisp, and only the specks right by
 * the lens and the far distance soften.
 */
const focusDistance = 18
const focusRange = 40
/** Size of the blur when fully soft. */
const bokehScale = 1

/** How fast the beams drift and change. */
const shaftSpeed = 0.12
/** The beams fade out between these depths (world y). */
const shaftBottom = -28
const shaftTop = 10
/** Steps along each line of sight, and how far it looks. */
const steps = 12
const reach = 45
/** How quickly water dims light along the line of sight. */
const absorption = 0.045

// Two directions across the beams: noise sampled across them, and constant
// along them, draws long columns of light.
const acrossU = new Vector3(1, 0, 0).cross(lightDirection).normalize()
const acrossV = new Vector3().crossVectors(lightDirection, acrossU).normalize()

export const createUnderwater = () => {
	const eye = uniform(new Vector3())
	/** Turns view directions into world directions. */
	const cameraRotation = uniform(new Matrix3())
	/** The camera's view half-width and half-height at distance 1. */
	const viewEdges = uniform(new Vector2(1, 1))
	const near = uniform(0.1)
	const far = uniform(2000)
	const aspect = uniform(1)
	const strength = uniform(shaftStrength)

	const shimmer = Fn(() => {
		const t = time.mul(shimmerSpeed)
		const p = vec2(screenUV.x.mul(aspect), screenUV.y).mul(shimmerScale)
		const offset = vec2(
			mx_noise_float(vec3(p, t)),
			mx_noise_float(vec3(p.add(17.3), t.add(9.1)))
		)
		// Same distance across as down, whatever the window's shape.
		return screenUV.add(
			offset.mul(vec2(float(1).div(aspect), 1)).mul(shimmerAmount)
		)
	})

	const shafts = Fn(([uv, depth]: [Node<'vec2'>, Node<'float'>]) => {
		// Line of sight through this pixel, in view space (looking down -z).
		const rayView = vec3(
			uv.x.mul(2).sub(1).mul(viewEdges.x),
			uv.y.mul(-2).add(1).mul(viewEdges.y),
			-1
		)
		const viewZ = perspectiveDepthToViewZ(depth, near, far)
		const distance = viewZ.negate().mul(rayView.length()).min(reach)
		const direction = cameraRotation.mul(rayView.normalize())
		const stepLength = distance.div(steps)
		// Offset each pixel's steps differently, so they don't show as bands.
		const jitter = interleavedGradientNoise(screenCoordinate.xy)

		const total = float(0).toVar()
		const drift = time.mul(shaftSpeed)
		Loop(steps, ({ i }) => {
			const along = float(i).add(jitter).mul(stepLength)
			const point = eye.add(direction.mul(along))
			const across = vec2(dot(point, vec3(acrossU)), dot(point, vec3(acrossV)))
			const noise = mx_noise_float(vec3(across.mul(shaftScale), drift))
			const beam = smoothstep(0.15, 0.75, noise)
			const height = smoothstep(shaftBottom, shaftTop, point.y)
			total.addAssign(beam.mul(height).mul(exp(along.mul(-absorption))))
		})

		return total.mul(stepLength)
	})

	/** The underwater look over the shared scene pass, in linear light. */
	const build = (scene: Scene, camera: Camera): PostProcessingOutput => {
		// Its own pass rather than the shared multisampled one: the effects
		// below read depth, which can't be sampled from a multisampled pass.
		const scenePass = pass(scene, camera)

		// Shimmer first, by sampling the scene through it, so the blur below
		// stays in the graph: its result is only rendered when the blur node
		// itself is used, not its texture.
		const uv = shimmer()
		const sceneColor = scenePass.getTextureNode('output').sample(uv)
		const depth = scenePass.getTextureNode('depth').sample(uv).x
		const light = shafts(uv, depth).mul(strength)
		const lit = convertToTexture(
			vec4(sceneColor.rgb.add(shaftColor.mul(light)), sceneColor.a)
		)

		// The pass isn't multisampled, so smooth jagged edges here instead.
		const smoothed = convertToTexture(fxaa(lit))

		const viewZ = perspectiveDepthToViewZ(depth, near, far)
		const blurred = dof(smoothed, viewZ, focusDistance, focusRange, bokehScale)

		return {
			output: blurred,
			dispose: [scenePass, lit, smoothed, blurred],
		}
	}

	return {
		build,
		/** Call each frame, after the camera has moved. */
		update(camera: PerspectiveCamera, energy: number) {
			const tanHalfFov = Math.tan(((camera.fov / 2) * Math.PI) / 180)
			eye.value.setFromMatrixPosition(camera.matrixWorld)
			cameraRotation.value.setFromMatrix4(camera.matrixWorld)
			viewEdges.value.set(tanHalfFov * camera.aspect, tanHalfFov)
			near.value = camera.near
			far.value = camera.far
			aspect.value = camera.aspect
			strength.value = shaftStrength * (1 + energy * shaftSwell)
		},
	}
}
