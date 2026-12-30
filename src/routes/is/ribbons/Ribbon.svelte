<script
	module
	lang="ts"
>
	import { Vector3, CatmullRomCurve3, Color } from 'three'

	export type RibbonPath = 'sweep' | 'spiral'

	/** Extra gap, so a dash is fully off the line at both ends of its trip. */
	const DASH_MARGIN = 0.05

	/**
	 * For a single dash `length` long (as a fraction of the ribbon), the dash
	 * offsets where it sits just past the far end (`start`) and just past the
	 * near end (`end`). Between them nothing of the ribbon shows, so it can
	 * be switched on or off at either point without popping.
	 */
	export const dashTrip = (length: number) => ({
		start: DASH_MARGIN,
		end: 1 + length + DASH_MARGIN,
	})

	const orange = new Color('#fe3d00')
	const purple = new Color('#9800fe')

	/** Points sampled along each path. */
	const SAMPLES = 100

	/** Small seeded random generator (mulberry32), so a seed gives one path. */
	const random = (seed: number) => {
		let a = Math.floor(seed * 2 ** 32) >>> 0
		return () => {
			a = (a + 0x6d2b79f5) >>> 0
			let t = a
			t = Math.imul(t ^ (t >>> 15), t | 1)
			t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
			return ((t ^ (t >>> 14)) >>> 0) / 4294967296
		}
	}

	/**
	 * Builds a smooth path from a seed. `size` scales how far the path
	 * strays from a straight line.
	 */
	const makePath = (kind: RibbonPath, seed: number, size: number) => {
		const r = random(seed)
		const controls: Vector3[] = []

		if (kind === 'spiral') {
			const turns = 1 + r() * 1.5
			const radius = (0.6 + r() * 0.8) * size
			const phase = r() * Math.PI * 2
			const steps = 16
			for (let k = 0; k <= steps; k += 1) {
				const u = k / steps
				const angle = phase + u * turns * Math.PI * 2
				controls.push(
					new Vector3(
						Math.cos(angle) * radius,
						(u - 0.5) * 3,
						Math.sin(angle) * radius
					)
				)
			}
		} else {
			// A sweep from one side to the other through a few random bends.
			const bends = 4 + Math.floor(r() * 2)
			for (let k = 0; k < bends; k += 1) {
				controls.push(
					new Vector3(
						-3 + (6 * k) / (bends - 1),
						(r() * 2 - 1) * 1.2 * size,
						(r() * 2 - 1) * 1.2 * size
					)
				)
			}
		}

		// Turn the whole path so the ribbons don't all run the same way.
		const turn = r() * Math.PI * 2
		const tilt = (r() * 2 - 1) * 0.5
		for (const p of controls) {
			p.applyAxisAngle(new Vector3(0, 1, 0), turn)
			p.applyAxisAngle(new Vector3(1, 0, 0), tilt)
		}

		const points = new CatmullRomCurve3(controls).getPoints(SAMPLES)
		// Phases for the wobble, so each ribbon moves differently.
		const phases = [r(), r(), r()].map((x) => x * Math.PI * 2)
		return { points, phases, ...frames(points) }
	}

	/**
	 * Two directions across the path at every point (normal and binormal),
	 * carried along it smoothly, so a braid can wind around the path without
	 * flipping.
	 */
	const frames = (points: Vector3[]) => {
		const last = points.length - 1
		const normals: Vector3[] = []
		const binormals: Vector3[] = []
		const tangent = new Vector3()
		let normal = new Vector3()

		for (let i = 0; i <= last; i += 1) {
			tangent
				.subVectors(points[Math.min(i + 1, last)], points[Math.max(i - 1, 0)])
				.normalize()

			if (i === 0) {
				// Any direction across the first tangent will do.
				const helper =
					Math.abs(tangent.y) < 0.9
						? new Vector3(0, 1, 0)
						: new Vector3(1, 0, 0)
				normal.crossVectors(tangent, helper).normalize()
			} else {
				// Carry the previous normal along, keeping it across the path.
				normal = normal
					.clone()
					.addScaledVector(tangent, -normal.dot(tangent))
					.normalize()
			}

			normals.push(normal.clone())
			binormals.push(new Vector3().crossVectors(tangent, normal).normalize())
		}
		return { normals, binormals }
	}

	/** How far braided strands sit from the shared path, in path units. */
	const BRAID_RADIUS = 0.14
	/** Turns each strand makes around the path along its length. */
	const BRAID_TURNS = 3
	/** How fast the whole braid rotates, in radians per second. */
	const BRAID_SPIN = 1.6
</script>

<script lang="ts">
	import type { Props as ThrelteProps } from '@threlte/core/webgpu'
	import type { Mesh } from 'three'
	import { T, useTask } from '@threlte/core/webgpu'
	import { MeshLineMaterial, MeshLineGeometry } from '@threlte/extras/webgpu'

	interface Props extends ThrelteProps<Mesh> {
		baseWidth?: number
		baseDashOffset?: number
		dashOffset?: number
		opacity?: number
		dashRatio?: number
		/**
		 * One dash this long (a fraction of the ribbon) with a gap longer than
		 * the ribbon, so at most one dash shows. Overrides `dashRatio`; drive
		 * `dashOffset` from `dashTrip(length).start` to `.end`.
		 */
		dashLength?: number
		/** Multiplier on how wide the ribbon swells as its dash travels. */
		thickness?: number
		/** A fixed color. Without one, the ribbon cycles orange to purple. */
		color?: string
		/** Picks the path. A new seed gives the ribbon a new path. */
		seed?: number
		/** The kind of path to build from the seed. */
		path?: RibbonPath
		/** How far the path strays from a straight line. */
		pathSize?: number
		/** How far the ribbon ripples away from its path. */
		wobble?: number
		/**
		 * The path shared with the ribbon's group. With one, `scatter` blends
		 * between moving with the group (0) and moving on its own (1).
		 */
		groupSeed?: number
		/** Sideways position on its own. */
		x?: number
		/** Sideways position within its group's bundle. */
		groupX?: number
		/** Read every frame: 0 = move with the group, 1 = move alone. */
		scatter?: { value: number }
		/** Read every frame: how much the group twists into a braid (0..1). */
		braid?: { value: number }
		/** This ribbon's angle around the braid, in radians. */
		braidPhase?: number
		/** The center of the group's bundle, which braided strands wrap. */
		groupAnchorX?: number
	}

	let {
		baseWidth = 0.3,
		baseDashOffset = 0,
		opacity = 1,
		dashRatio = 0.8,
		dashOffset,
		dashLength,
		thickness = 1,
		color: fixedColor,
		seed = 0.5,
		path = 'sweep',
		pathSize = 1,
		wobble = 0.15,
		groupSeed,
		x,
		groupX,
		scatter,
		braid,
		braidPhase = 0,
		groupAnchorX,
		...rest
	}: Props = $props()

	let mesh = $state.raw<Mesh>()

	let offset = $derived(dashOffset ?? baseDashOffset)

	let animatedOffset = $state(0)
	let cycleColor = $state('#ffffff')
	const color = $derived(fixedColor ?? cycleColor)
	const tmpColor = new Color()

	const width = $derived(
		Math.max((Math.sin(offset * 2) / 5) * thickness + baseWidth, 0.01)
	)

	const own = $derived(makePath(path, seed, pathSize))
	const group = $derived(
		groupSeed === undefined ? undefined : makePath(path, groupSeed, pathSize)
	)

	// The points handed to the geometry. A new array each frame makes it
	// rewrite its buffers; the Vector3s themselves are reused.
	const working = Array.from({ length: SAMPLES + 1 }, () => new Vector3())
	let points = $state.raw<Vector3[]>([])

	const ownRipple = new Vector3()
	const groupRipple = new Vector3()

	/** How far a path's point `u` (0..1 along it) ripples at `time`. */
	const rippleAt = (
		out: Vector3,
		phases: number[],
		u: number,
		time: number
	) => {
		const [a, b, c] = phases
		// Calmer at the ends, loosest in the middle.
		const amount = wobble * Math.sin(Math.PI * u)
		return out
			.set(
				Math.sin(time * 1.3 + u * 7 + a),
				Math.sin(time * 1.7 + u * 5 + b),
				Math.sin(time * 1.1 + u * 9 + c)
			)
			.multiplyScalar(amount)
	}

	/**
	 * Lay out the points for this frame: the group's path and ripple, the
	 * ribbon's own, or a blend, by `mix` (0 = group, 1 = own).
	 */
	const ripple = (time: number, mix: number, twist: number) => {
		const last = own.points.length - 1
		for (let i = 0; i <= last; i += 1) {
			const u = i / last
			rippleAt(ownRipple, own.phases, u, time)
			working[i].copy(own.points[i]).add(ownRipple)

			if (group && mix < 1) {
				rippleAt(groupRipple, group.phases, u, time)
				tmpVector.copy(group.points[i]).add(groupRipple)

				// Wind around the shared path, meeting it at the ends.
				if (twist > 0) {
					const angle =
						braidPhase + u * BRAID_TURNS * Math.PI * 2 + time * BRAID_SPIN
					const radius = BRAID_RADIUS * twist * Math.sin(Math.PI * u)
					tmpVector
						.addScaledVector(group.normals[i], Math.cos(angle) * radius)
						.addScaledVector(group.binormals[i], Math.sin(angle) * radius)
				}

				working[i].lerpVectors(tmpVector, working[i], mix)
			}
		}
		points = working.slice(0, last + 1)
	}

	const tmpVector = new Vector3()

	let time = 0

	useTask((delta) => {
		time += delta

		// increase the dash offset
		if (dashOffset === undefined) {
			animatedOffset += delta / 2
		}

		const mix = group ? (scatter?.value ?? 1) : 1
		const twist = group ? (braid?.value ?? 0) : 0

		// Hidden ribbons don't need to move; just keep one valid shape.
		if (opacity > 0 || points.length === 0) ripple(time, mix, twist)

		// Slide between the bundle position and the ribbon's own. While
		// braiding, strands also close in on the bundle's center line.
		if (mesh && x !== undefined) {
			let bundleX = groupX ?? x
			if (groupX !== undefined && groupAnchorX !== undefined) {
				bundleX += (groupAnchorX - groupX) * twist
			}
			mesh.position.x = bundleX + (x - bundleX) * mix
		}

		// Transition between two colors over time.
		if (fixedColor === undefined) {
			const t = Math.sin(time * 2) * 0.5 + 0.5
			cycleColor = `#${tmpColor.lerpColors(orange, purple, t).getHexString()}`
		}
	})
</script>

<T.Mesh
	bind:ref={mesh}
	position.y={3}
	scale={2}
	{...rest}
>
	<MeshLineGeometry {points} />
	<MeshLineMaterial
		{width}
		{color}
		dashArray={dashLength === undefined ? 1.1 : dashTrip(dashLength).end}
		dashRatio={dashLength === undefined
			? dashRatio
			: 1 - dashLength / dashTrip(dashLength).end}
		dashOffset={dashOffset ?? baseDashOffset + animatedOffset}
		transparent
		{opacity}
		depthTest={false}
	/>
</T.Mesh>
