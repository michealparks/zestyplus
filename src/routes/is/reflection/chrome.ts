import { Color, Vector3, Vector4 } from 'three'
import {
	cameraPosition,
	cos,
	cross,
	dot,
	exp,
	float,
	Fn,
	mix,
	mx_noise_float,
	normalize,
	positionGeometry,
	positionWorld,
	reflect,
	smoothstep,
	uniform,
	vec3,
} from 'three/tsl'
import { MeshBasicNodeMaterial, type Node } from 'three/webgpu'

export const SHOCK_COUNT = 4
export const SPIKE_COUNT = 21

type Vec3Node = Node<'vec3'>
type FloatNode = Node<'float'>

const vec4Uniforms = (count: number) =>
	Array.from({ length: count }, () => uniform(new Vector4(0, 1, 0, 0)))

const light = (width: number, height: number) => ({
	/** Direction from the blob to the light. */
	direction: uniform(new Vector3(0, 0, 1)),
	color: uniform(new Color('white')),
	width,
	height,
})

export const createUniforms = () => ({
	/** Drives the flow of the surface noise. */
	time: uniform(0),
	/** Overall radius of the blob. */
	radius: uniform(1),
	/** Height of the slow, wide ripples. */
	ripple: uniform(0),
	/** Height of the fine shiver. */
	shiver: uniform(0),
	/** Shockwaves: direction they started from, and strength. */
	shocks: vec4Uniforms(SHOCK_COUNT),
	/** Seconds since each shockwave started. */
	shockAges: Array.from({ length: SHOCK_COUNT }, () => uniform(100)),
	/** Ferrofluid spikes: direction, and height. */
	spikes: vec4Uniforms(SPIKE_COUNT),
	/** Tall strips and a wide panel, orbiting the blob. */
	lights: [light(0.35, 1.5), light(0.6, 0.9), light(0.12, 2)],
	/** Brightness of the lights. */
	glow: uniform(1),
})

export type Uniforms = ReturnType<typeof createUniforms>

/** The light arriving from a direction: soft boxes in a dark studio. */
export const createStudio = (u: Uniforms) =>
	Fn(([incoming]: [Vec3Node]) => {
		// Below the horizon is the mirror floor: the same room, dimmer
		const direction = vec3(incoming.x, incoming.y.abs(), incoming.z).toVar()
		const bounce = mix(0.35, 1, smoothstep(-0.03, 0.03, incoming.y))

		// Faint cool ceiling, so the chrome keeps its shape
		const sky = smoothstep(0, 1, direction.y)
		const result = mix(vec3(0.002), vec3(0.03, 0.035, 0.07), sky).toVar()

		// Overhead panel
		result.addAssign(
			vec3(0.3, 0.32, 0.4).mul(smoothstep(0.86, 0.93, direction.y))
		)

		for (const { direction: to, color, width, height } of u.lights) {
			const side = normalize(cross(vec3(0, 1, 0), to))
			const up = cross(to, side)
			const facing = dot(direction, to)
			const depth = facing.max(0.001)
			const x = dot(direction, side).div(depth).abs()
			const y = dot(direction, up).div(depth).abs()
			const box = smoothstep(width, width * 0.8, x)
				.mul(smoothstep(height, height * 0.85, y))
				.mul(smoothstep(0, 0.1, facing))
			// Light spilling around the box
			const halo = facing.max(0).pow(3).mul(0.22)

			result.addAssign(color.mul(box.add(halo)).mul(u.glow))
		}

		return result.mul(bounce)
	})

/** Distance from the blob's centre to its surface in a direction. */
const createSurface = (u: Uniforms) =>
	Fn(([direction]: [Vec3Node]) => {
		const flow = vec3(0, u.time.mul(0.35), u.time.mul(0.2))
		const height = mx_noise_float(direction.mul(1.5).add(flow))
			.mul(u.ripple)
			.toVar()

		height.addAssign(
			mx_noise_float(direction.mul(7).sub(flow.mul(6))).mul(u.shiver)
		)

		u.shocks.forEach((shock, i) => {
			const age = u.shockAges[i]
			const angle = dot(direction, shock.xyz).clamp(-0.9999, 0.9999).acos()
			const distance = angle.sub(age.mul(4))
			const packet = exp(distance.mul(distance).mul(-9))

			height.addAssign(
				cos(distance.mul(7))
					.mul(packet)
					.mul(exp(age.mul(-2.5)))
					.mul(shock.w)
			)
		})

		// Straight-sided cones, rounded off at the tip and flared at the base
		const tip = 0.05
		for (const spike of u.spikes) {
			const away = float(1).sub(dot(direction, spike.xyz)).max(0).mul(2)
			const slope = away
				.add(tip * tip)
				.sqrt()
				.sub(tip)
			height.addAssign(exp(slope.mul(-10)).mul(spike.w))
		}

		return u.radius.mul(height.add(1))
	})

const createChrome = (u: Uniforms, normal: Vec3Node) => {
	const studio = createStudio(u)

	return Fn(() => {
		const view = normalize(positionWorld.sub(cameraPosition))
		const n = normal.toVar()
		const fresnel = float(1).sub(dot(n, view).negate().clamp(0, 1)).pow(5)

		return studio(reflect(view, n)).mul(mix(0.85, 1.2, fresnel))
	})()
}

export const createBlobMaterial = (u: Uniforms) => {
	const surface = createSurface(u)
	const direction = normalize(positionGeometry)

	// Work the normal out per pixel from the surface function, so reflections
	// stay smooth however bent the mesh is.
	const normal = Fn(() => {
		const d = direction.toVar()
		const epsilon = 0.01
		const helper = d.y
			.abs()
			.lessThan(0.9)
			.select(vec3(0, 1, 0), vec3(1, 0, 0))
		const tangent = normalize(cross(helper, d)).toVar()
		const bitangent = cross(d, tangent).toVar()

		const point = (offset: Vec3Node) => {
			const p = normalize(d.add(offset)).toVar()
			return p.mul(surface(p) as FloatNode)
		}

		const center = d.mul(surface(d) as FloatNode).toVar()
		const a = point(tangent.mul(epsilon)).sub(center)
		const b = point(bitangent.mul(epsilon)).sub(center)

		return normalize(cross(a, b))
	})() as Vec3Node

	const material = new MeshBasicNodeMaterial()
	material.positionNode = direction.mul(surface(direction) as FloatNode)
	material.colorNode = createChrome(u, normal)
	return material
}
