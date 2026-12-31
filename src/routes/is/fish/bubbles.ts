import {
	DynamicDrawUsage,
	InstancedBufferAttribute,
	InstancedMesh,
	MeshBasicNodeMaterial,
	Object3D,
	SphereGeometry,
	Vector3,
} from 'three/webgpu'
import {
	attribute,
	cameraPosition,
	color,
	mix,
	positionGeometry,
	positionLocal,
	positionWorld,
	smoothstep,
	vec3,
} from 'three/tsl'
import type Node from 'three/src/nodes/core/Node.js'

// Air bubbles. Loose trails rise all through the water, and snares release a
// fresh cluster from below. The music only decides when a cluster appears;
// after that it rises like any other.
//
// Small bubbles are round. Big ones can't hold that shape: water flattens them
// into a dome with a flat, rippling underside.

// ---- Tuning ----
const trailCount = 32
const bubblesPerTrail = 14
/** Clusters that can be rising at once, and the most bubbles in each. */
const burstCount = 6
const bubblesPerBurst = 18
/** Shortest time between clusters, in seconds, so busy snares don't flood. */
const burstGap = 1.4
/** Bubbles in trails fill this box in front of the camera, and wrap round. */
const box = new Vector3(60, 36, 36)

const trailTotal = trailCount * bubblesPerTrail
const total = trailTotal + burstCount * bubblesPerBurst

interface Bubble {
	position: Vector3
	radius: number
	speed: number
	seed: number
	/** Spirals per second, in radians; small bubbles jitter faster. */
	spin: number
}

interface Burst {
	origin: Vector3
	/** Seconds since it was released. */
	age: number
	/** Bubbles in it: more for a harder hit. */
	size: number
	/** `position` is each bubble's offset once the cluster has spread out. */
	bubbles: (Bubble & { delay: number })[]
}

export interface BubbleView {
	eye: Vector3
	yaw: number
	pitch: number
	/** The view's half-width and half-height at distance 1. */
	halfWidth: number
	halfHeight: number
}

const random = (min: number, max: number) => min + Math.random() * (max - min)
const clamp01 = (value: number) => Math.min(1, Math.max(0, value))
/** Wraps a number into -0.5 to 0.5. */
const wrap = (value: number) => value - Math.round(value)

const createBubble = (position: Vector3, speed: number): Bubble => {
	// Mostly tiny, with the odd big one.
	const radius = 0.028 + Math.random() ** 4 * 0.12
	return {
		position,
		radius,
		speed,
		seed: random(0, Math.PI * 2),
		spin: 2.2 + random(0, 0.12) / (radius + 0.03),
	}
}

/**
 * `waterAt` gives the water's colour along a line of sight, from its height
 * (-1 straight down to 1 straight up).
 */
const createMaterial = (waterAt: (height: Node<'float'>) => Node<'vec3'>) => {
	const shape = attribute<'vec4'>('shape', 'vec4')
	const ripple = shape.x
	const phase = shape.y
	/** How much of the lower half is flattened away. */
	const dome = shape.z
	/** Width over height. */
	const flatness = shape.w
	const radius = attribute<'float'>('radius', 'float')

	const p = positionGeometry
	const a = p.x.mul(2.2).add(phase)
	const b = p.z.mul(1.9).sub(phase.mul(0.7))
	const c = p.y.mul(3).add(p.x.mul(2)).add(phase.mul(1.4))
	const swell = a.sin().mul(b.cos()).add(c.sin().mul(0.5))

	const material = new MeshBasicNodeMaterial({
		transparent: true,
		depthWrite: false,
	})
	material.positionNode = positionLocal
		.add(p.mul(radius).mul(ripple).mul(swell))
		.add(vec3(0, p.y.min(0).negate().mul(dome).mul(radius).div(flatness), 0))

	// The matching surface direction, worked out per pixel so it stays smooth.
	const lower = mix(1, dome.oneMinus(), smoothstep(0.05, -0.15, p.y))
	const slope = vec3(
		a.cos().mul(b.cos()).mul(2.2).add(c.cos()),
		c.cos().mul(1.5),
		a.sin().mul(b.sin()).mul(-1.9)
	)
	const normal = vec3(p.x, p.y.mul(flatness).div(lower), p.z)
		.sub(slope.mul(ripple))
		.normalize()

	// Light can't leave water for air at a shallow angle, so the outer part of
	// a bubble is a mirror and the middle is a clear window. The mirror shows
	// the real water around it: bright above, deep below, and the sky overhead
	// as a small bent highlight.
	const toEye = cameraPosition.sub(positionWorld).normalize()
	const facing = normal.dot(toEye).saturate()
	const height = toEye.negate().reflect(normal).y
	const mirror = smoothstep(0.7, 0.2, facing)
	const sky = smoothstep(0.6, 0.85, height)

	material.colorNode = mix(waterAt(height).mul(1.15), color('#eefbff'), sky)
	material.opacityNode = mirror
		.mul(sky.mul(0.3).add(0.5))
		.add(sky.mul(0.05))
		.add(0.02)
	return material
}

export const createBubbles = (
	waterAt: (height: Node<'float'>) => Node<'vec3'>
) => {
	const geometry = new SphereGeometry(1, 24, 16)
	const shape = new InstancedBufferAttribute(new Float32Array(total * 4), 4)
	const radii = new InstancedBufferAttribute(new Float32Array(total), 1)
	shape.setUsage(DynamicDrawUsage)
	radii.setUsage(DynamicDrawUsage)
	geometry.setAttribute('shape', shape)
	geometry.setAttribute('radius', radii)

	const material = createMaterial(waterAt)
	const mesh = new InstancedMesh(geometry, material, total)
	mesh.instanceMatrix.setUsage(DynamicDrawUsage)
	mesh.frustumCulled = false

	const trails = Array.from({ length: trailCount }, () => {
		const x = random(0, box.x)
		const y = random(0, box.y)
		const z = random(0, box.z)
		// A trail climbs together, so it stays a trail.
		const speed = random(1.1, 2)
		return Array.from({ length: bubblesPerTrail }, () =>
			createBubble(
				new Vector3(
					x + random(-0.45, 0.45),
					y + Math.random() ** 1.5 * 11,
					z + random(-0.45, 0.45)
				),
				speed
			)
		)
	}).flat()

	const bursts = Array.from({ length: burstCount }, (): Burst => ({
		origin: new Vector3(),
		age: Infinity,
		size: 0,
		bubbles: Array.from({ length: bubblesPerBurst }, () => ({
			...createBubble(
				new Vector3().randomDirection().multiplyScalar(random(0.3, 1.3)),
				random(1.6, 2.6)
			),
			delay: random(0, 0.7),
		})),
	}))
	let nextBurst = 0
	let sinceBurst = Infinity

	const dummy = new Object3D()

	const place = (
		index: number,
		{ radius, seed, spin }: Bubble,
		x: number,
		y: number,
		z: number,
		fade: number,
		time: number
	) => {
		// They spiral on the way up, wider for bigger ones.
		const turn = time * spin + seed
		const swing = 0.05 + radius * 0.9
		dummy.position.set(
			x + Math.sin(turn) * swing,
			y,
			z + Math.cos(turn) * swing
		)
		const big = clamp01((radius - 0.04) / 0.07)
		const flatness = 1 + big * (0.35 + Math.sin(time * 5 + seed) * 0.1)
		const width = radius * fade * (1 + big * 0.25)
		dummy.scale.set(width, width / flatness, width)
		dummy.updateMatrix()
		mesh.setMatrixAt(index, dummy.matrix)
		shape.setXYZW(
			index,
			0.015 + big * 0.075,
			time * (3 + big * 2) + seed * 7,
			big * 0.5,
			flatness
		)
		radii.setX(index, width)
	}

	/** Releases a cluster low in the view. */
	const release = (view: BubbleView, strength: number) => {
		const burst = bursts[nextBurst]
		nextBurst = (nextBurst + 1) % burstCount
		const distance = random(9, 18)
		const across = random(-0.75, 0.75) * view.halfWidth * distance
		burst.origin.set(
			view.eye.x - Math.sin(view.yaw) * distance + Math.cos(view.yaw) * across,
			view.eye.y + (Math.tan(view.pitch) - view.halfHeight * 0.8) * distance,
			view.eye.z - Math.cos(view.yaw) * distance - Math.sin(view.yaw) * across
		)
		burst.age = 0
		burst.size = Math.round(bubblesPerBurst * (0.4 + clamp01(strength) * 0.6))
	}

	return {
		mesh,
		/** Leaves the mesh itself to Threlte, which disposes it on unmount. */
		dispose() {
			geometry.dispose()
			material.dispose()
		},
		/** `snare` is the strength of a hit on the frame it lands, otherwise 0. */
		update(
			view: BubbleView,
			pace: number,
			snare: number,
			time: number,
			dt: number
		) {
			const { eye } = view
			sinceBurst += dt
			if (snare > 0 && sinceBurst > burstGap) {
				release(view, snare)
				sinceBurst = 0
			}

			for (let i = 0; i < trailTotal; i += 1) {
				const bubble = trails[i]
				const { position } = bubble
				position.y += bubble.speed * pace * dt

				// Place within the box, from -0.5 to 0.5 on each axis.
				const x = wrap((position.x - eye.x) / box.x)
				const y = wrap((position.y - eye.y) / box.y)
				const z = wrap((position.z - eye.z) / box.z)
				// Shrink away at the edges of the box and right by the camera, so
				// none pop in or out.
				const edge = 0.5 - Math.max(Math.abs(x), Math.abs(y), Math.abs(z))
				place(
					i,
					bubble,
					eye.x + x * box.x,
					eye.y + y * box.y,
					eye.z + (z - 0.5) * box.z,
					Math.min(1, edge * 12),
					time
				)
			}

			let index = trailTotal
			for (const burst of bursts) {
				burst.age += dt
				for (let i = 0; i < bubblesPerBurst; i += 1) {
					const bubble = burst.bubbles[i]
					const { position, speed, delay } = bubble
					const age = i < burst.size ? burst.age - delay : -1
					// Swell into view, and shrink away once well up the water.
					const fade = clamp01(age * 4) * clamp01((14 - age) / 2)
					if (fade === 0 || !Number.isFinite(age)) {
						place(index, bubble, 0, 0, 0, 0, time)
					} else {
						// Released together, then drifting apart.
						const spread = 0.25 + 0.75 * (1 - Math.exp(-age * 0.9))
						place(
							index,
							bubble,
							burst.origin.x + position.x * spread,
							burst.origin.y + position.y * spread + speed * age,
							burst.origin.z + position.z * spread,
							fade,
							time
						)
					}
					index += 1
				}
			}

			mesh.instanceMatrix.needsUpdate = true
			shape.needsUpdate = true
			radii.needsUpdate = true
		},
	}
}
