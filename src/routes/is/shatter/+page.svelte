<script lang="ts">
	import { usePostProcessing } from '#lib/hooks/postprocessing.svelte.js'
	import {
		BoxGeometry,
		BufferGeometry,
		Color,
		CapsuleGeometry,
		Float32BufferAttribute,
		MeshPhysicalNodeMaterial,
		NeutralToneMapping,
		SphereGeometry,
		DirectionalLight,
		Fog,
		Mesh,
		MeshBasicNodeMaterial,
		Quaternion,
		Vector3,
	} from 'three/webgpu'
	import { ConvexObjectBreaker } from 'three/addons'
	import {
		Fn,
		atan,
		floor,
		fract,
		luminance,
		materialEmissive,
		mix,
		mx_noise_float,
		mx_worley_noise_vec2,
		pass,
		positionLocal,
		screenSize,
		screenUV,
		sin,
		smoothstep,
		step,
		uniform,
		vec2,
		vec3,
		vec4,
	} from 'three/tsl'
	import { bloom } from 'three/addons/tsl/display/BloomNode.js'
	import type Node from 'three/src/nodes/core/Node.js'
	import type UniformNode from 'three/src/nodes/core/UniformNode.js'
	import { T, useTask, useThrelte } from '@threlte/core/webgpu'
	import {
		Collider,
		AutoColliders,
		RigidBody,
		useRapier,
	} from '@threlte/rapier'
	import type { RigidBody as RapierRigidBody } from '@dimforge/rapier3d-compat'

	import { useAnalyser, LOG_BIN_COUNT } from '#lib/analyser.svelte.js'
	import Lightformer from '#lib/components/Lightformer.svelte'

	const { scene, toneMapping, camera } = useThrelte()

	// The default AgX tone mapping pulls saturated colors toward gray, which
	// left the shards looking flat outside their highlights. Neutral keeps
	// them vivid.
	$effect(() => {
		const previous = toneMapping.current
		toneMapping.set(NeutralToneMapping)
		return () => toneMapping.set(previous)
	})
	const { world, rapier } = useRapier()
	const analyser = useAnalyser()

	// --- Tuning ---------------------------------------------------------------

	/** A punch must reach this fraction of the recent peak to count as a hit. */
	const PUNCH_GATE = 0.35
	/** How long (s) the recent punch peak takes to decay by 1/e. */
	const PUNCH_PEAK_DECAY = 8
	/** Minimum seconds between shots. */
	const MIN_SHOT_GAP = 0.15
	/** Strength at or above which a hit triggers slow motion. */
	const SLOWMO_STRENGTH = 0.85
	const SLOWMO_COOLDOWN = 5
	const SLOWMO_SCALE = 0.12
	const SLOWMO_HOLD = 0.35
	/** Shots arrive this far (radians) off the line to the camera. */
	const SHOT_TILT_MIN = 0.35
	const SHOT_TILT_MAX = 0.95
	/** How much the ring of pieces also carries on along the shot. */
	const RING_FORWARD = 0.2
	const CAMERA_POSITION: [number, number, number] = [0, 1, 10]
	/** Chance that a freshly broken cube later pulls itself back together. */
	const REFORM_CHANCE = 0.3
	const REFORM_DURATION = 1.4
	const DISSOLVE_DURATION = 1.2
	const MAX_SHARDS = 260
	/** Most broken cubes on screen at once, dissolving ones included. */
	const MAX_GROUPS = 4
	const MAX_GROUP_AGE = 25
	/** Spectrum bins the shards are spread across, bass near the impact. */
	const BIN_MIN = 4
	const BIN_MAX = Math.min(110, LOG_BIN_COUNT - 1)
	/** Seconds for broken faces to lose about two thirds of their heat. */
	const COOL_TIME = 1.6
	/** How much a loud band warms its shards back up. */
	const REHEAT = 0.55
	/** Heat the seams glow with as a cube pulls itself back together. */
	const REFORM_HEAT = 0.7

	// --- Types ----------------------------------------------------------------

	interface Cube {
		kind: 'cube'
		id: number
		mesh: Mesh<BoxGeometry, MeshPhysicalNodeMaterial>
		size: number
		pos: Vector3
		quat: Quaternion
		spin: Vector3
		body?: RapierRigidBody
		born: number
	}

	interface Shard {
		id: number
		mesh: Mesh
		/** The cube's original, polished surface. */
		material: MeshPhysicalNodeMaterial
		/** Freshly broken faces: rougher, and they glow. */
		inner: MeshPhysicalNodeMaterial
		/** How hot the broken faces are: 1 just broken, cooling toward 0. */
		heat: number
		/** The heat the broken faces' crust pattern follows, music included. */
		heatUniform: UniformNode<'float', number>
		bin: number
		/** Center in the cube's frame at the moment of breaking. */
		localPos: Vector3
		homePos: Vector3
		homeQuat: Quaternion
		startPos: Vector3
		startQuat: Quaternion
		linvel: Vector3
		angvel: Vector3
		body?: RapierRigidBody
	}

	interface Group {
		kind: 'group'
		id: number
		size: number
		pos: Vector3
		quat: Quaternion
		shards: Shard[]
		state: 'flying' | 'reforming' | 'whole' | 'dissolving'
		/** Time the current state started. */
		since: number
		reformAt?: number
		born: number
	}

	type Target = Cube | Group

	interface Projectile {
		id: number
		mesh: Mesh
		pos: Vector3
		vel: Vector3
		target: Target
		strength: number
		hit: boolean
		life: number
	}

	// --- Scene setup ----------------------------------------------------------

	$effect(() => {
		const { y } = world.gravity
		world.gravity.y = 0
		return () => (world.gravity.y = y)
	})

	$effect(() => {
		scene.fog = new Fog('#000', 2, 20)
		return () => (scene.fog = null)
	})

	// Slow motion: scale every physics step while this page is mounted.
	let timeScale = 1
	let slowmoAt = -Infinity

	$effect(() => {
		const step = world.step
		world.step = function (
			this: typeof world,
			...args: Parameters<typeof step>
		) {
			this.timestep *= timeScale
			return step.apply(this, args)
		}
		return () => {
			// Drop the own property so the prototype method shows through again.
			delete (world as Partial<typeof world>).step
		}
	})

	const light = new DirectionalLight()
	// A cool light from behind picks out edges against the black.
	const rimLight = new DirectionalLight('#9cc3ff', 2.5)
	rimLight.position.set(-4, 3, -6)

	// --- Impact frames ----------------------------------------------------------
	// On the biggest hits the picture flips for a few frames, as in a comic:
	// a white page, everything solid in black, molten faces in red, and speed
	// lines bursting from where the shot landed.

	/** 1 while an impact frame shows, 0 otherwise. */
	const impact = uniform(0)
	/** Where the shot landed, in screen UV. */
	const impactCenter = uniform(new Vector3(0.5, 0.5, 0))
	/** Reshuffles the speed lines for each impact. */
	const impactSeed = uniform(0)
	/** When the current impact began, or -Infinity. */
	let impactAt = -Infinity
	/** Seconds [from, to) the inverted picture shows: a hit, a gap, a hit. */
	const IMPACT_FLASHES = [
		[0, 0.06],
		[0.09, 0.14],
	]
	const SPEED_LINES = 140
	const impactPaper = vec3(2.2)
	const impactInk = vec3(0)
	const impactRed = vec3(2.4, 0.08, 0.02)

	const hash = (x: Node<'float'>) => fract(sin(x.mul(12.9898)).mul(43758.5453))

	const startImpact = (at: Vector3) => {
		const projected = v2.copy(at).project(camera.current)
		impactCenter.value.set(0.5 + projected.x / 2, 0.5 - projected.y / 2, 0)
		impactSeed.value = Math.random() * 100
		impactAt = time
	}

	const updateImpact = () => {
		const t = time - impactAt
		impact.value = IMPACT_FLASHES.some(([from, to]) => t >= from && t < to)
			? 1
			: 0
	}

	// Bloom the brightest parts: glowing broken faces, glints, the flash.
	usePostProcessing(({ scene, camera }) => {
		const scenePass = pass(scene, camera)
		const sceneColor = scenePass.getTextureNode('output')
		const depth = scenePass.getTextureNode('depth')
		const bloomPass = bloom(sceneColor, 0.6, 0.4, 0.8)
		const lit = sceneColor.add(bloomPass)

		const inverted = Fn(() => {
			const solid = step(depth, 0.99999)
			const hot = smoothstep(0.35, 0.6, luminance(lit.rgb))

			// Wedges around the impact: thin near it, wider further out, each
			// starting at its own distance.
			const offset = screenUV
				.sub(impactCenter.xy)
				.mul(vec2(screenSize.x.div(screenSize.y), 1))
			const wedge = floor(
				atan(offset.y, offset.x).div(Math.PI * 2).add(0.5).mul(SPEED_LINES)
			).add(impactSeed)
			const isLine = step(0.72, hash(wedge))
			const start = hash(wedge.add(17.3)).mul(0.25).add(0.12)
			const line = isLine.mul(step(start, offset.length()))

			const background = mix(impactPaper, impactInk, line)
			const object = mix(impactInk, impactRed, hot)
			return vec4(mix(background, object, solid), 1)
		})()

		return {
			output: mix(lit, inverted, impact),
			dispose: [bloomPass, scenePass],
		}
	})

	// --- Molten colour --------------------------------------------------------

	/** Cooling glow, from dark through deep red and orange to yellow-white. */
	const heatStops = [
		new Color('#000000'),
		new Color('#4a0802'),
		new Color('#c8300a'),
		new Color('#ff8c2a'),
		new Color('#fff0c8'),
	]

	/** Sets `out` to the glow colour for heat 0–1. */
	const heatColor = (heat: number, out: Color) => {
		const x = clamp01(heat) * (heatStops.length - 1)
		const i = Math.min(Math.floor(x), heatStops.length - 2)
		return out.lerpColors(heatStops[i], heatStops[i + 1], x - i)
	}

	/**
	 * Obsidian: near-black volcanic glass, mirror-smooth, with a faint oily
	 * sheen. Shared by whole cubes and the outer faces of pieces.
	 */
	const surfaceMaterial = () =>
		new MeshPhysicalNodeMaterial({
			color: '#0c0b10',
			roughness: 0.08,
			metalness: 0,
			clearcoat: 1,
			clearcoatRoughness: 0.02,
			ior: 1.5,
			iridescence: 0.25,
			iridescenceIOR: 1.3,
		})

	/**
	 * The face left where the cube was cut open: molten rock under a crust.
	 * Freshly broken it glows all over; as it cools, dark plates of crust
	 * close over it until only the seams between them still glow.
	 */
	const fractureMaterial = (heat: UniformNode<'float', number>) => {
		const material = new MeshPhysicalNodeMaterial({
			color: '#1a0e0b',
			roughness: 0.75,
			metalness: 0,
		})
		const p = positionLocal.mul(7)
		const cells = mx_worley_noise_vec2(p)
		const seamWidth = mix(0.03, 0.6, heat)
		const seams = smoothstep(seamWidth, 0, cells.y.sub(cells.x))
		const swirl = mx_noise_float(p.mul(0.6)).mul(0.5).add(0.5)
		const plates = heat.mul(heat).mul(mix(0.35, 1, swirl))
		material.emissiveNode = materialEmissive.mul(seams.max(plates))
		return material
	}

	// --- State ----------------------------------------------------------------

	const breaker = new ConvexObjectBreaker()
	let nextId = 0
	let time = 0

	let cube = $state.raw<Cube | undefined>()
	let groups = $state.raw<Group[]>([])
	let projectiles = $state.raw<Projectile[]>([])

	/** What the next shot is aimed at. */
	let target: Target | undefined

	const PROJECTILE_LENGTH = 0.6
	const PROJECTILE_HALF_LENGTH = PROJECTILE_LENGTH / 2 + 0.025
	const projectileGeometry = new CapsuleGeometry(0.025, PROJECTILE_LENGTH, 4, 8)
	const projectileMaterial = new MeshBasicNodeMaterial({ color: '#fff' })
	const tipPos = new Vector3()
	const shotDir = new Vector3()

	interface Flash {
		id: number
		mesh: Mesh<SphereGeometry, MeshBasicNodeMaterial>
		age: number
		size: number
	}

	const FLASH_DURATION = 0.18
	const flashGeometry = new SphereGeometry(1, 16, 12)
	let flashes = $state.raw<Flash[]>([])

	/** A quick burst of light where a shot lands. */
	const spawnFlash = (at: Vector3, strength: number) => {
		const material = new MeshBasicNodeMaterial({
			color: '#fff',
			transparent: true,
			depthWrite: false,
		})
		const mesh = new Mesh(flashGeometry, material)
		mesh.position.copy(at)
		mesh.scale.setScalar(0.001)
		flashes = [
			...flashes,
			{ id: nextId++, mesh, age: 0, size: 0.25 + 0.45 * strength },
		]
	}

	const updateFlashes = (dt: number) => {
		if (flashes.length === 0) return
		let done = false
		for (const f of flashes) {
			f.age += dt
			const t = clamp01(f.age / FLASH_DURATION)
			f.mesh.scale.setScalar(
				Math.max(0.001, f.size * (0.3 + 0.7 * Math.sqrt(t)))
			)
			f.mesh.material.opacity = (1 - t) ** 2
			if (t >= 1) {
				f.mesh.material.dispose()
				done = true
			}
		}
		if (done) flashes = flashes.filter((f) => f.age < FLASH_DURATION)
	}
	const UP = new Vector3(0, 1, 0)

	const v1 = new Vector3()
	const v2 = new Vector3()
	const q1 = new Quaternion()

	const rand = (min: number, max: number) => min + Math.random() * (max - min)
	const clamp01 = (x: number) => Math.min(1, Math.max(0, x))
	const easeInOutCubic = (t: number) =>
		t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2

	/**
	 * Start dissolving the oldest groups until at most `max` are still in
	 * play. The current target is never touched.
	 */
	const makeRoom = (max: number) => {
		const live = groups.filter((g) => g.state !== 'dissolving' && g !== target)
		const inPlay = live.length + (target?.kind === 'group' ? 1 : 0)
		for (let i = 0; i < inPlay - max && i < live.length; i++) {
			startDissolve(live[i])
		}
	}

	const spawnCube = () => {
		// This cube becomes a group when it breaks, so leave room for it.
		makeRoom(MAX_GROUPS - 1)
		const size = rand(1, 1.5)
		const material = surfaceMaterial()
		const mesh = new Mesh(new BoxGeometry(size, size, size), material)
		mesh.castShadow = mesh.receiveShadow = true
		mesh.scale.setScalar(0.001)

		cube = {
			kind: 'cube',
			id: nextId++,
			mesh,
			size,
			pos: new Vector3(rand(-2.5, 2.5), rand(-1.2, 1.2), rand(-1.5, 1)),
			quat: new Quaternion().random(),
			spin: new Vector3().randomDirection().multiplyScalar(rand(0.2, 0.6)),
			born: time,
		}
		target = cube
	}

	spawnCube()

	/**
	 * Breaks `source` (centered at the origin, no rotation) at `point`, going
	 * `depth` levels deep. Everything happens in the cube's own frame.
	 */
	const fracture = (
		source: Mesh,
		point: Vector3,
		normal: Vector3,
		depth: number
	) => {
		breaker.prepareBreakableObject(
			source,
			1,
			new Vector3(),
			new Vector3(),
			true
		)

		let pieces: Mesh[] = [source]
		for (let d = 0; d < depth; d++) {
			const next: Mesh[] = []
			for (const piece of pieces) {
				piece.geometry.computeBoundingSphere()
				const radius = piece.geometry.boundingSphere?.radius ?? 0
				const tooSmall = d > 0 && radius < 0.15
				if (tooSmall || pieces.length + next.length > 160) {
					next.push(piece)
					continue
				}
				const radial = d === 0 ? 2 : 1
				// The breaker occasionally fails on thin pieces; keep those whole.
				let cut: Mesh[]
				try {
					cut = breaker.subdivideByImpact(
						piece,
						point,
						normal,
						radial,
						1
					) as Mesh[]
				} catch {
					cut = [piece]
				}
				next.push(...cut)
			}
			pieces = next
		}
		return pieces
	}

	const ta = new Vector3()
	const tb = new Vector3()
	const tc = new Vector3()

	/** Volume of a closed triangle mesh, by summing signed tetrahedra. */
	const volumeOf = (mesh: Mesh) => {
		const position = mesh.geometry.getAttribute('position')
		const index = mesh.geometry.getIndex()
		const count = index ? index.count : position.count
		let volume = 0
		for (let i = 0; i < count; i += 3) {
			ta.fromBufferAttribute(position, index ? index.getX(i) : i)
			tb.fromBufferAttribute(position, index ? index.getX(i + 1) : i + 1)
			tc.fromBufferAttribute(position, index ? index.getX(i + 2) : i + 2)
			volume += ta.dot(tb.cross(tc)) / 6
		}
		return Math.abs(volume)
	}

	/**
	 * The breaker can produce slivers that are nearly flat. Rapier either
	 * can't build a hull for them (crashing collider creation) or gives them
	 * almost no mass, which blows up the simulation and leaves the wasm world
	 * locked. Keep only pieces with real volume and some thickness.
	 */
	const isSolid = (mesh: Mesh) => {
		const positions = mesh.geometry.getAttribute('position')?.array
		let ok = positions !== undefined && positions.length >= 12

		if (ok) {
			mesh.geometry.computeBoundingSphere()
			const r = mesh.geometry.boundingSphere?.radius ?? 0
			const volume = volumeOf(mesh)
			// A cube scores ~1.5 here, a flat shard close to 0.
			ok = volume > 2e-4 && r > 0 && volume / r ** 3 > 0.05
		}

		if (ok) {
			// The hull is only computed when the shape is turned into its raw
			// form, which yields undefined when Rapier can't build one.
			const desc = rapier.ColliderDesc.convexHull(new Float32Array(positions!))
			const raw = desc?.shape.intoRaw() as { free(): void } | undefined
			raw?.free()
			ok = raw !== undefined
		}

		if (!ok) mesh.geometry.dispose()
		return ok
	}

	/** Sets every shard's launch velocity, pushed away from the impact point. */
	const aimShards = (
		group: Group,
		impact: Vector3,
		normal: Vector3,
		strength: number
	) => {
		const speed = 1.5 + strength * 5.5
		const spin = 0.5 + strength * 8

		for (const shard of group.shards) {
			// Push outward from the shot's line, not from the impact point, so
			// the pieces spread in a ring around the shot.
			const offset = v1.copy(shard.localPos).sub(impact)
			const radial = offset.addScaledVector(normal, -offset.dot(normal))
			if (radial.lengthSq() < 1e-6) {
				radial.randomDirection()
				radial.addScaledVector(normal, -radial.dot(normal))
			}
			radial.normalize().addScaledVector(normal, RING_FORWARD).normalize()

			shard.linvel
				.copy(radial)
				.applyQuaternion(group.quat)
				.multiplyScalar(speed * rand(0.8, 1.2))
			shard.angvel.randomDirection().multiplyScalar(spin * Math.random())
		}
	}

	/**
	 * Sorts a piece's triangles into two material groups: faces that lie on
	 * the original cube's surface (0) and faces made by the cuts (1).
	 * `offset` is the piece's center in the cube's frame, `half` the cube's
	 * half size.
	 */
	const splitFaces = (
		geometry: BufferGeometry,
		offset: Vector3,
		half: number
	) => {
		const source = geometry.index ? geometry.toNonIndexed() : geometry
		const position = source.getAttribute('position')
		const normal = source.getAttribute('normal')
		const eps = half * 2e-3
		const outer: number[] = []
		const inner: number[] = []

		const onSurface = (tri: number) => {
			for (let axis = 0; axis < 3; axis++) {
				for (const side of [-half, half]) {
					let all = true
					for (let k = 0; k < 3 && all; k++) {
						const c =
							position.getComponent(tri * 3 + k, axis) +
							offset.getComponent(axis)
						all = Math.abs(c - side) < eps
					}
					if (all) return true
				}
			}
			return false
		}

		for (let tri = 0; tri < position.count / 3; tri++) {
			;(onSurface(tri) ? outer : inner).push(tri)
		}

		const order = [...outer, ...inner]
		const positions = new Float32Array(order.length * 9)
		const normals = new Float32Array(order.length * 9)
		order.forEach((tri, i) => {
			for (let k = 0; k < 9; k++) {
				positions[i * 9 + k] = position.array[tri * 9 + k]
				normals[i * 9 + k] = normal.array[tri * 9 + k]
			}
		})

		const result = new BufferGeometry()
		result.setAttribute('position', new Float32BufferAttribute(positions, 3))
		result.setAttribute('normal', new Float32BufferAttribute(normals, 3))
		result.addGroup(0, outer.length * 3, 0)
		result.addGroup(outer.length * 3, inner.length * 3, 1)
		result.computeBoundingSphere()

		if (source !== geometry) source.dispose()
		geometry.dispose()
		return result
	}

	const breakCube = (
		c: Cube,
		impact: Vector3,
		normal: Vector3,
		strength: number
	) => {
		const depth = strength < 0.35 ? 1 : strength < 0.8 ? 2 : 3

		// The breaker needs an unrotated mesh at the origin; we put the pieces
		// back into the cube's pose afterwards.
		const source = new Mesh(c.mesh.geometry, c.mesh.material)
		const pieces = fracture(source, impact, normal, depth)

		// Rank by distance from the impact: nearest pieces listen to the bass.
		const ranked = pieces
			.filter(isSolid)
			.map((mesh) => ({ mesh, d: mesh.position.distanceTo(impact) }))
			.sort((a, b) => a.d - b.d)

		const group: Group = {
			kind: 'group',
			id: nextId++,
			size: c.size,
			pos: c.pos.clone(),
			quat: c.quat.clone(),
			shards: [],
			state: 'flying',
			since: time,
			born: time,
		}

		ranked.forEach(({ mesh }, i) => {
			const t = ranked.length > 1 ? i / (ranked.length - 1) : 0
			const material = surfaceMaterial()
			const heatUniform = uniform(1)
			const inner = fractureMaterial(heatUniform)
			const localPos = mesh.position.clone()
			mesh.geometry = splitFaces(mesh.geometry, localPos, c.size / 2)
			mesh.position.set(0, 0, 0)
			mesh.quaternion.identity()
			mesh.material = [material, inner]
			mesh.castShadow = mesh.receiveShadow = true

			const homePos = localPos.clone().applyQuaternion(c.quat).add(c.pos)

			group.shards.push({
				id: nextId++,
				mesh,
				material,
				inner,
				heat: 1,
				heatUniform,
				bin: Math.round(BIN_MIN + t * (BIN_MAX - BIN_MIN)),
				localPos,
				homePos,
				homeQuat: c.quat.clone(),
				startPos: new Vector3(),
				startQuat: new Quaternion(),
				linvel: new Vector3(),
				angvel: new Vector3(),
			})
		})

		aimShards(group, impact, normal, strength)

		c.mesh.material.dispose()
		cube = undefined
		// Hard cap: if dissolving groups would still push us over, drop the
		// oldest of them now rather than wait for the fade to finish.
		while (groups.length >= MAX_GROUPS) {
			const fading = groups.find((g) => g.state === 'dissolving')
			if (!fading) break
			removeGroup(fading)
		}
		groups = [...groups, group]
		afterBreak(group)
	}

	const breakWhole = (
		g: Group,
		impact: Vector3,
		normal: Vector3,
		strength: number
	) => {
		aimShards(g, impact, normal, strength)
		for (const shard of g.shards) {
			shard.heat = 1
			const body = shard.body
			if (!body) continue
			body.setBodyType(rapier.RigidBodyType.Dynamic, true)
			body.setLinvel(shard.linvel, true)
			body.setAngvel(shard.angvel, true)
		}
		g.state = 'flying'
		g.since = time
		afterBreak(g)
	}

	/** Decide whether this group comes back together or a new cube appears. */
	const afterBreak = (g: Group) => {
		target = undefined
		if (Math.random() < REFORM_CHANCE) {
			g.reformAt = time + rand(1.5, 3)
		} else {
			g.reformAt = undefined
			spawnCube()
		}
	}

	const initShard = (shard: Shard, body: RapierRigidBody) => {
		shard.body = body
		body.setLinvel(shard.linvel, true)
		body.setAngvel(shard.angvel, true)
	}

	const startReform = (g: Group) => {
		g.state = 'reforming'
		g.since = time
		g.reformAt = undefined
		for (const shard of g.shards) {
			const body = shard.body
			if (!body) continue
			const t = body.translation()
			const r = body.rotation()
			shard.startPos.set(t.x, t.y, t.z)
			shard.startQuat.set(r.x, r.y, r.z, r.w)
			body.setBodyType(rapier.RigidBodyType.KinematicPositionBased, true)
		}
	}

	const startDissolve = (g: Group) => {
		g.state = 'dissolving'
		g.since = time
		g.reformAt = undefined
		if (target === g) target = undefined
		for (const shard of g.shards) {
			for (const material of [shard.material, shard.inner]) {
				material.transparent = true
				material.depthWrite = false
				material.needsUpdate = true
			}
		}
	}

	const removeGroup = (g: Group) => {
		for (const shard of g.shards) {
			shard.mesh.geometry.dispose()
			shard.material.dispose()
			shard.inner.dispose()
		}
		groups = groups.filter((other) => other !== g)
		// If the group was waiting to reform, there would be nothing to shoot.
		if (
			!target &&
			!cube &&
			!groups.some(
				(other) => other.reformAt !== undefined || other.state === 'reforming'
			)
		) {
			spawnCube()
		}
	}

	const fire = (strength: number) => {
		if (!target) return

		// Come in at an angle from the camera's side: the ring of pieces forms
		// around the shot's line, so it faces the camera at a readable tilt
		// while the streak itself still has some length on screen.
		const toCamera = new Vector3(...CAMERA_POSITION).sub(target.pos).normalize()
		const tiltAxis = new Vector3()
			.randomDirection()
			.addScaledVector(toCamera, -1)
			.cross(toCamera)
			.normalize()
		const dir = toCamera
			.clone()
			.applyAxisAngle(tiltAxis, rand(SHOT_TILT_MIN, SHOT_TILT_MAX))

		// Aim close to the center so the ring comes out even.
		const aim = v1
			.set(rand(-0.15, 0.15), rand(-0.15, 0.15), rand(-0.15, 0.15))
			.multiplyScalar(target.size)
			.applyQuaternion(target.quat)
			.add(target.pos)

		const pos = aim.clone().addScaledVector(dir, 3)
		const vel = aim
			.clone()
			.sub(pos)
			.normalize()
			.multiplyScalar(20 + 25 * strength)

		const mesh = new Mesh(projectileGeometry, projectileMaterial)
		mesh.position.copy(pos)
		mesh.quaternion.setFromUnitVectors(UP, v2.copy(vel).normalize())

		projectiles = [
			...projectiles,
			{ id: nextId++, mesh, pos, vel, target, strength, hit: false, life: 0 },
		]
	}

	/** Returns the impact point in the target's frame, or undefined. */
	const hitTest = (t: Target, worldPos: Vector3) => {
		const local = v1
			.copy(worldPos)
			.sub(t.pos)
			.applyQuaternion(q1.copy(t.quat).invert())
		const h = t.size / 2
		return Math.abs(local.x) <= h &&
			Math.abs(local.y) <= h &&
			Math.abs(local.z) <= h
			? local.clone()
			: undefined
	}

	const isHittable = (t: Target) =>
		t.kind === 'cube' ? t === cube : t.state === 'whole'

	const updateProjectiles = (dt: number) => {
		let removed = false
		for (const p of projectiles) {
			p.life += dt
			const dir = shotDir.copy(p.vel).normalize()

			// Step in small increments so fast shots can't skip over the cube.
			const travel = p.vel.length() * dt
			const steps = Math.max(1, Math.ceil(travel / 0.05))
			for (let i = 0; i < steps && !p.hit; i++) {
				p.pos.addScaledVector(p.vel, dt / steps)
				if (!isHittable(p.target)) continue
				// Test the front tip, so the streak never shows inside the cube.
				const tip = tipPos
					.copy(p.pos)
					.addScaledVector(dir, PROJECTILE_HALF_LENGTH)
				const impact = hitTest(p.target, tip)
				if (!impact) continue

				p.hit = true
				spawnFlash(tip, p.strength)
				const normal = p.vel
					.clone()
					.normalize()
					.applyQuaternion(q1.copy(p.target.quat).invert())
				if (p.target.kind === 'cube') {
					breakCube(p.target, impact, normal, p.strength)
				} else {
					breakWhole(p.target, impact, normal, p.strength)
				}

				if (
					p.strength >= SLOWMO_STRENGTH &&
					time - slowmoAt > SLOWMO_COOLDOWN
				) {
					slowmoAt = time
					timeScale = SLOWMO_SCALE
					startImpact(tip)
				}
			}
			p.mesh.position.copy(p.pos)
			if (p.hit || p.life > 1) removed = true
		}
		if (removed) projectiles = projectiles.filter((p) => !p.hit && p.life <= 1)
	}

	// --- Punch detection --------------------------------------------------------

	let prevPunch = 0
	let punchPeak = 0.0005
	let eventPeak = 0
	let rising = false
	let lastShot = -Infinity

	const detectPunch = (dt: number) => {
		const p = analyser.punch
		punchPeak = Math.max(
			p,
			punchPeak * Math.exp(-dt / PUNCH_PEAK_DECAY),
			0.0005
		)

		if (p > prevPunch) {
			if (p / punchPeak > PUNCH_GATE) {
				rising = true
				eventPeak = Math.max(eventPeak, p)
			}
		} else if (p < prevPunch && rising) {
			// The punch just peaked: fire, scaled by how big it was.
			rising = false
			if (time - lastShot > MIN_SHOT_GAP && analyser.level > 0.002) {
				lastShot = time
				fire(clamp01((eventPeak / punchPeak - PUNCH_GATE) / (1 - PUNCH_GATE)))
			}
			eventPeak = 0
		}
		prevPunch = p
	}

	// --- Frame loop ---------------------------------------------------------------

	useTask((delta) => {
		time += delta

		// Ease out of slow motion after a short hold.
		if (timeScale < 1 && time - slowmoAt > SLOWMO_HOLD) {
			timeScale += (1 - timeScale) * (1 - Math.exp(-delta * 1.5))
			if (timeScale > 0.995) timeScale = 1
		}
		const dt = delta * timeScale

		detectPunch(delta)
		updateProjectiles(dt)
		updateFlashes(dt)
		updateImpact()

		// The intact cube grows in, spins, and glows a little on punches.
		if (cube) {
			const s = clamp01((time - cube.born) / 0.3)
			cube.mesh.scale.setScalar(Math.max(0.001, easeInOutCubic(s)))
			q1.setFromAxisAngle(
				v1.copy(cube.spin).normalize(),
				cube.spin.length() * dt
			)
			cube.quat.premultiply(q1)
			cube.body?.setNextKinematicRotation(cube.quat)
			// Heat showing through the glass on punches.
			const glow = clamp01(analyser.punch / punchPeak)
			heatColor(0.25 + glow * 0.25, cube.mesh.material.emissive)
			cube.mesh.material.emissiveIntensity = glow * glow * 0.8
		}

		const total = groups.reduce((n, g) => n + g.shards.length, 0)

		// Too many pieces around: dissolve the oldest group that isn't in play.
		if (total > MAX_SHARDS) {
			const oldest = groups.find((g) => g !== target && g.state === 'flying')
			if (oldest) startDissolve(oldest)
		}

		for (const g of groups) {
			if (g.state === 'flying') {
				if (g.reformAt !== undefined && time >= g.reformAt) startReform(g)
				else if (g.reformAt === undefined && time - g.born > MAX_GROUP_AGE)
					startDissolve(g)
			} else if (g.state === 'reforming') {
				g.since += delta - dt // reform plays at slow-motion speed too
				const t = clamp01((time - g.since) / REFORM_DURATION)
				const e = easeInOutCubic(t)
				for (const shard of g.shards) {
					// The seams warm up as they close, and cool once whole.
					shard.heat = Math.max(shard.heat, REFORM_HEAT * e)
					shard.body?.setNextKinematicTranslation(
						v1.lerpVectors(shard.startPos, shard.homePos, e)
					)
					shard.body?.setNextKinematicRotation(
						q1.slerpQuaternions(shard.startQuat, shard.homeQuat, e)
					)
				}
				if (t >= 1) {
					g.state = 'whole'
					g.since = time
					g.born = time
					target = g
				}
			} else if (g.state === 'dissolving') {
				const t = clamp01((time - g.since) / DISSOLVE_DURATION)
				for (const shard of g.shards) {
					shard.material.opacity = shard.inner.opacity = 1 - t
					shard.mesh.scale.setScalar(Math.max(0.001, 1 - t * 0.7))
				}
				if (t >= 1) removeGroup(g)
			}
		}

		// Broken faces cool over time (at slow-motion speed too), and each
		// shard's spectrum bin warms it back up. The obsidian stays black.
		const spectrum = analyser.logSmooth01
		const cooling = Math.exp(-dt / COOL_TIME)
		for (const g of groups) {
			for (const shard of g.shards) {
				shard.heat *= cooling
				const v = spectrum[shard.bin] ?? 0
				const heat = clamp01(shard.heat + v * v * REHEAT)
				shard.heatUniform.value = heat
				// The colour of the hottest part; the crust pattern dims the rest.
				heatColor(0.45 + heat * 0.55, shard.inner.emissive)
				shard.inner.emissiveIntensity = 1 + heat * 4
				// A dim ember in the glass, only while it's really hot, so cooled
				// obsidian stays black.
				heatColor(0.5, shard.material.emissive)
				shard.material.emissiveIntensity = heat ** 4 * 0.4
			}
		}
	})
</script>

<T.PerspectiveCamera
	makeDefault
	position={CAMERA_POSITION}
	oncreate={(ref) => ref.lookAt(0, 0, 0)}
/>

<T
	is={light}
	intensity={3}
	position={[5, 5, 5]}
	castShadow
	shadow.camera.left={-5}
	shadow.camera.right={5}
	shadow.camera.top={5}
	shadow.camera.bottom={-5}
	shadow.mapSize.width={4096}
	shadow.mapSize.height={4096}
/>
<T is={rimLight} />
<T.HemisphereLight args={['#dfe8ff', '#2a2238', 1.2]} />

{#each cube ? [cube] : [] as c (c.id)}
	<T.Group
		position={c.pos.toArray()}
		quaternion={c.quat.toArray()}
	>
		<RigidBody
			type="kinematicPosition"
			oncreate={(ref) => {
				c.body = ref
			}}
		>
			<Collider
				shape="cuboid"
				args={[c.size / 2, c.size / 2, c.size / 2]}
			/>
			<T is={c.mesh} />
		</RigidBody>
	</T.Group>
{/each}

{#each groups as group (group.id)}
	{#each group.shards as shard (shard.id)}
		<T.Group
			position={shard.homePos.toArray()}
			quaternion={shard.homeQuat.toArray()}
		>
			<RigidBody
				linearDamping={0.5}
				angularDamping={0.4}
				canSleep={false}
				oncreate={(ref) => initShard(shard, ref)}
			>
				<AutoColliders shape="convexHull">
					<T is={shard.mesh} />
				</AutoColliders>
			</RigidBody>
		</T.Group>
	{/each}
{/each}

{#each projectiles as p (p.id)}
	<T is={p.mesh} />
{/each}

{#each flashes as f (f.id)}
	<T is={f.mesh} />
{/each}

<!-- Reflections for the obsidian: a warm glow, a pale key, a cool rim. -->
<Lightformer
	color1="#ff5a14"
	color2="#f2f4ff"
	color3="#3050ff"
/>
