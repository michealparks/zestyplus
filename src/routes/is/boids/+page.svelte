<script lang="ts">
	import { usePostProcessing } from '#lib/hooks/postprocessing.svelte.js'
	import { T, useTask, useThrelte } from '@threlte/core/webgpu'
	import {
		BoidsController,
		ControlHelper,
		BoidsWorkerPlanner,
	} from '#lib/boids/index.js'
	import {
		InstancedMesh,
		Object3D,
		Matrix4,
		Vector3,
		Quaternion,
		Color,
		MeshStandardNodeMaterial,
		LineBasicNodeMaterial,
		Fog,
		BufferGeometry,
		BufferAttribute,
		DynamicDrawUsage,
		DoubleSide,
		AdditiveBlending,
		type PerspectiveCamera,
	} from 'three/webgpu'
	import { pass, mrt, output, emissive, uniform } from 'three/tsl'
	import { bloom } from 'three/addons/tsl/display/BloomNode.js'
	import { useAnalyser } from '#lib'

	const analyser = useAnalyser()

	let iterateRequested = false

	// create a boids controller with the given boundary [2000, 600, 2000]
	// subdivide the world in to 10*10*10 cubes by passing subDivisionCount as 10
	// this will reduce the time spent for finding nearby entities
	const boidsController = new BoidsController(2000, 1000, 2000, 10)
	// Flocking weights are driven by the music every frame; see `flock` below.
	boidsController.attractWeight = 1.5

	const flockEntityCount = 2000
	const obstacleEntityCount = 100

	// create worker planner to run the simulation in WebWorker thread.
	// keep the default worker count as 4
	const workerPlanner = new BoidsWorkerPlanner(boidsController, () => {
		iterateRequested = false
	})
	workerPlanner.init()

	const controlHelper = new ControlHelper(boidsController, workerPlanner)
	// controlHelper.addDebugControls()

	// add initial entities for an interesting view
	controlHelper.addBoids(flockEntityCount)
	controlHelper.addObstacles(obstacleEntityCount)

	useTask(() => {
		// if the iterate is not requested, make a new iteration request
		if (!iterateRequested) {
			workerPlanner.requestIterate()
			iterateRequested = true
		}
	})

	// Each boid is a slim body plus two wings. The wings are their own
	// instanced meshes so each can be rotated about the spine to flap.
	const bodyMesh = new InstancedMesh(undefined, undefined, flockEntityCount)
	const leftWingMesh = new InstancedMesh(undefined, undefined, flockEntityCount)
	const rightWingMesh = new InstancedMesh(
		undefined,
		undefined,
		flockEntityCount
	)
	const boidMeshes = [bodyMesh, leftWingMesh, rightWingMesh]

	/** One wing: a swept triangle hinged on the spine (the z axis). */
	const wingGeometry = (side: 1 | -1) => {
		const geometry = new BufferGeometry()
		geometry.setAttribute(
			'position',
			new BufferAttribute(
				new Float32Array([0, 0, 1.5, 0, 0, -1.5, side * 3.5, 0, -1.2]),
				3
			)
		)
		geometry.computeVertexNormals()
		return geometry
	}
	const obstacleMesh = new InstancedMesh(
		undefined,
		undefined,
		obstacleEntityCount
	)

	const boundary = boidsController.getBoundary()

	const color = new Color()
	const object = new Object3D()
	const matrix = new Matrix4()
	const position = new Vector3()
	const scale = new Vector3(1, 1, 1)

	const identity = new Quaternion()
	const flapQuaternion = new Quaternion()
	const wingQuaternion = new Quaternion()
	const zAxis = new Vector3(0, 0, 1)

	// Each bubble gets its own slice of the spectrum: unique
	// frequencies spaced log-evenly from 40 Hz to 10 kHz (like is/grid), then
	// shuffled so neighbours in space listen to different parts of the music.
	const lowHz = 40
	const highHz = 10_000
	const order = Array.from({ length: obstacleEntityCount }, (_, i) => i)
	for (let i = order.length - 1; i > 0; i -= 1) {
		const j = Math.floor(Math.random() * (i + 1))
		;[order[i], order[j]] = [order[j], order[i]]
	}
	const bubbleHz = Float32Array.from(
		order,
		(n) => lowHz * Math.pow(highHz / lowHz, n / (obstacleEntityCount - 1))
	)

	// Drum hits only reach the bubbles listening in that drum's range.
	const inRange = (hz: number, ranges: [number, number][]) =>
		ranges.some(([a, b]) => hz >= a && hz <= b) ? 1 : 0
	const kickWeight = Float32Array.from(bubbleHz, (hz) =>
		inRange(hz, [[40, 130]])
	)
	const snareWeight = Float32Array.from(bubbleHz, (hz) =>
		inRange(hz, [
			[150, 300],
			[1500, 5000],
		])
	)
	const hatWeight = Float32Array.from(bubbleHz, (hz) =>
		inRange(hz, [[7000, 16000]])
	)
	const pulses = new Float32Array(obstacleEntityCount)
	boidsController.obstaclePulls = new Float32Array(obstacleEntityCount)

	// Smoothed music state for the flocking rules.
	const flock = {
		/** Slow loudness: quiet = tight, slow cloud; loud = fast, streaming. */
		mood: 0,
		/** Jumps on a kick, then fades: blows the flock apart. */
		scatter: 0,
	}

	// Colour follows frequency along a small palette, warm lows to cool highs,
	// with a little per-bubble jitter so neighbouring bands aren't identical.
	// One is picked at random each time the page loads. Lows to highs.
	const palettes = [
		// ember to ice
		['#ffb347', '#ff6b4a', '#d9466f', '#2a9d9f', '#8fd8ff'],
		// deep sea
		['#0b3d91', '#1f6fb2', '#2a9d9f', '#6fd6c4', '#e0fff4'],
		// dusk
		['#3b1f5c', '#7b2d8b', '#c94f7c', '#f08a5d', '#ffd39a'],
		// forest light
		['#1b4332', '#2d6a4f', '#74a57f', '#d4c685', '#fff1c1'],
		// neon noir
		['#2b0a3d', '#6a00f4', '#d100d1', '#ff4fa3', '#ffe3f1'],
		// glacier
		['#26364a', '#4a6fa5', '#86a8d6', '#c4d9f2', '#ffffff'],
		// citrus
		['#d7263d', '#f46036', '#f7a072', '#ffd166', '#fdf6b2'],
	]
	const paletteColors = palettes.map((hexes) =>
		hexes.map((hex) => new Color(hex))
	)
	const paletteIndex = Math.floor(Math.random() * palettes.length)
	const palette = paletteColors[paletteIndex]
	const white = new Color('white')
	/** Each bubble's spot along the palette, by its frequency plus jitter. */
	const bubbleHues = Float32Array.from(order, (n) => {
		const t = n / (obstacleEntityCount - 1) + (Math.random() - 0.5) * 0.06
		return Math.min(Math.max(t, 0), 1) * (palette.length - 1)
	})

	// Bubble glow: a soft floor so they always bloom a little, swelling with
	// the music's loudness and jumping on kicks.
	const bloomIntensity = uniform(0.3)
	let glow = 0

	// Each boid sits at a fixed spot along the palette; speed sets its
	// brightness. The palette itself drifts, for boids and bubbles alike:
	// every `paletteCycle` seconds it starts a `paletteFade`-second blend
	// into another one.
	const paletteCycle = 25
	const paletteFade = 10
	const boidHues = Float32Array.from(
		{ length: flockEntityCount },
		() => Math.random() * (palette.length - 1)
	)
	let scenePaletteFrom = paletteIndex
	let scenePaletteTo = paletteIndex
	let paletteClock = 0
	/** This frame's palette: `from` blended toward `to`. */
	const scenePalette = palette.map((c) => c.clone())

	/** Colour at `hue` (0 to palette length - 1) along this frame's palette. */
	const samplePalette = (hue: number, target: Color) => {
		const k = Math.min(Math.floor(hue), scenePalette.length - 2)
		return target.copy(scenePalette[k]).lerp(scenePalette[k + 1], hue - k)
	}

	const updateBoidPalette = (delta: number) => {
		paletteClock += delta
		if (paletteClock >= paletteCycle) {
			paletteClock -= paletteCycle
			scenePaletteFrom = scenePaletteTo
			do {
				scenePaletteTo = Math.floor(Math.random() * palettes.length)
			} while (scenePaletteTo === scenePaletteFrom)
		}
		const t = Math.min(1, paletteClock / paletteFade)
		const mix = t * t * (3 - 2 * t)
		const from = paletteColors[scenePaletteFrom]
		const to = paletteColors[scenePaletteTo]
		for (let k = 0; k < scenePalette.length; k += 1) {
			scenePalette[k].copy(from[k]).lerp(to[k], mix)
		}
	}

	/** Smoothed bank (roll) angle per boid, in radians. */
	const banks = new Float32Array(flockEntityCount)
	const maxBank = Math.PI / 3

	// Fade distant boids and bubbles into the black, so the flock has depth
	// and the far side of the world dissolves before its edge can be seen.
	$effect(() => {
		scene.fog = new Fog('#000', 200, 1300)
		return () => (scene.fog = null)
	})

	const sphereMaterial = new MeshStandardNodeMaterial()
	// Double-sided, so the flat wings show from above and below.
	const boidsMaterial = new MeshStandardNodeMaterial({ side: DoubleSide })

	// Smoothed boid positions, seeded from the simulation so boids don't fly
	// in from the corner on the first frames.
	const boidPositions = new Float32Array(flockEntityCount * 3)
	{
		const entities = boidsController.getFlockEntities()
		for (let i = 0; i < flockEntityCount; i += 1) {
			const { x, y, z, vx, vy, vz, localVelocity } = entities[i]
			boidPositions.set([x, y, z], i * 3)
			localVelocity.x = vx
			localVelocity.y = vy
			localVelocity.z = vz
		}
	}

	/** Wing-beat phase per boid; faster boids flap faster. */
	const flapPhases = Float32Array.from(
		{ length: flockEntityCount },
		() => Math.random() * Math.PI * 2
	)

	// --- Trails: a short fading line behind each boid ---
	/** Samples kept per boid; each trail is this many segments long. */
	const trailLength = 10
	/** Seconds between samples. */
	const trailInterval = 1 / 30
	const trailHistory = new Float32Array(flockEntityCount * trailLength * 3)
	for (let i = 0; i < flockEntityCount; i += 1) {
		for (let j = 0; j < trailLength; j += 1) {
			trailHistory.set(
				boidPositions.subarray(i * 3, i * 3 + 3),
				(i * trailLength + j) * 3
			)
		}
	}
	let trailHead = 0
	let trailTimer = 0

	const trailPositions = new BufferAttribute(
		new Float32Array(flockEntityCount * trailLength * 2 * 3),
		3
	).setUsage(DynamicDrawUsage)
	const trailColors = new BufferAttribute(
		new Float32Array(flockEntityCount * trailLength * 2 * 3),
		3
	).setUsage(DynamicDrawUsage)
	const trailGeometry = new BufferGeometry()
	trailGeometry.setAttribute('position', trailPositions)
	trailGeometry.setAttribute('color', trailColors)

	/** Brightness of trail point j (0 = at the boid), fading to nothing. */
	const trailFade = Float32Array.from(
		{ length: trailLength + 1 },
		(_, j) => 0.6 * (1 - j / trailLength) ** 2
	)

	// Additive, so overlapping trails glow and fade to black with no sorting.
	const trailMaterial = new LineBasicNodeMaterial({
		vertexColors: true,
		transparent: true,
		depthWrite: false,
		blending: AdditiveBlending,
	})

	// --- Camera: follows one flock, orbiting it slowly ---
	let cameraRef = $state<PerspectiveCamera>()
	/** Index of the boid whose flock the camera follows. */
	let lead = Math.floor(Math.random() * flockEntityCount)
	/** Seconds until the camera picks a new flock to follow. */
	let leadTimer = 20
	let orbitAngle = Math.random() * Math.PI * 2
	const flockCenter = new Vector3()
	/** Where the camera looks: a spring chasing the flock centre. */
	const cameraTarget = new Vector3()
	const cameraTargetVelocity = new Vector3()
	/** Where the orbit wants the camera; the camera springs after it. */
	const cameraGoal = new Vector3()
	const cameraVelocity = new Vector3()
	let cameraPrimed = false

	/**
	 * Critically damped spring, integrated implicitly so it is stable at any
	 * frame time: eases in and out with no overshoot, so the camera never
	 * starts or stops with a jolt. Higher omega settles faster (~4/omega s).
	 */
	const spring = (
		value: Vector3,
		velocity: Vector3,
		target: Vector3,
		omega: number,
		dt: number
	) => {
		const f = 1 + 2 * dt * omega
		const hoo = dt * omega * omega
		const hhoo = dt * hoo
		const detInv = 1 / (f + hhoo)
		for (const k of ['x', 'y', 'z'] as const) {
			const x = value[k]
			const v = velocity[k]
			value[k] = (f * x + dt * v + hhoo * target[k]) * detInv
			velocity[k] = (v + hoo * (target[k] - x)) * detInv
		}
	}

	/** Pulls a world-space point inside the ellipsoid at `maxR` of the world. */
	const keepInside = (p: Vector3, maxR: number) => {
		const r = Math.sqrt(
			(p.x / (boundary[0] / 2)) ** 2 +
				(p.y / (boundary[1] / 2)) ** 2 +
				(p.z / (boundary[2] / 2)) ** 2
		)
		if (r > maxR) p.multiplyScalar(maxR / r)
	}

	useTask((delta) => {
		const entities = boidsController.getFlockEntities()
		const bankEase = 1 - Math.exp(-delta * 4)
		updateBoidPalette(delta)

		trailTimer += delta
		const sampleTrail = trailTimer >= trailInterval
		if (sampleTrail) {
			trailTimer %= trailInterval
			trailHead = (trailHead + 1) % trailLength
		}
		const trailPos = trailPositions.array as Float32Array
		const trailCol = trailColors.array as Float32Array

		for (let i = 0, l = entities.length; i < l; i += 1) {
			const { x, y, z, vx, vy, vz, localVelocity } = entities[i]
			const o = i * 3

			// apply asymptotic smoothing
			const px = localVelocity.x
			const pz = localVelocity.z
			position.set(
				(boidPositions[o] = 0.9 * boidPositions[o] + 0.1 * x),
				(boidPositions[o + 1] = 0.9 * boidPositions[o + 1] + 0.1 * y),
				(boidPositions[o + 2] = 0.9 * boidPositions[o + 2] + 0.1 * z)
			)
			localVelocity.x = 0.9 * localVelocity.x + 0.1 * vx
			localVelocity.y = 0.9 * localVelocity.y + 0.1 * vy
			localVelocity.z = 0.9 * localVelocity.z + 0.1 * vz

			// Bank into turns: roll by how fast the heading swings round the
			// vertical axis (the signed angle between last and this velocity).
			const lx = localVelocity.x
			const lz = localVelocity.z
			const flat2 = lx * lx + lz * lz
			const turnRate =
				flat2 > 0.0001 && delta > 0 ? (px * lz - pz * lx) / flat2 / delta : 0
			const bankTarget = Math.max(-maxBank, Math.min(maxBank, turnRate * 0.6))
			banks[i] += (bankTarget - banks[i]) * bankEase

			object.position.copy(position)
			object.lookAt(
				position.x + localVelocity.x,
				position.y + localVelocity.y,
				position.z + localVelocity.z
			)
			object.rotateZ(banks[i])
			scale.setScalar(1)
			matrix.compose(position, object.quaternion, scale)
			bodyMesh.setMatrixAt(i, matrix)

			const speed = Math.sqrt(flat2 + localVelocity.y * localVelocity.y)
			const fast = Math.min(1, Math.max(0, (speed - 2) / 4))

			// Flap: faster and deeper when darting, a lazy glide when cruising.
			flapPhases[i] += delta * (5 + fast * 12)
			const flap = Math.sin(flapPhases[i]) * (0.25 + fast * 0.45)
			flapQuaternion.setFromAxisAngle(zAxis, flap)
			wingQuaternion.copy(object.quaternion).multiply(flapQuaternion)
			matrix.compose(position, wingQuaternion, scale)
			rightWingMesh.setMatrixAt(i, matrix)
			flapQuaternion.setFromAxisAngle(zAxis, -flap)
			wingQuaternion.copy(object.quaternion).multiply(flapQuaternion)
			matrix.compose(position, wingQuaternion, scale)
			leftWingMesh.setMatrixAt(i, matrix)

			// Cruising boids are dim, darting ones bright; bursts flash white.
			samplePalette(boidHues[i], color).multiplyScalar(0.3 + fast * 1.2)
			color.lerp(white, Math.max(0, fast - 0.75) * 1.2)
			for (const mesh of boidMeshes) mesh.setColorAt(i, color)

			// Trail: the boid, then its samples from newest to oldest.
			const h = i * trailLength
			if (sampleTrail) {
				trailHistory.set(boidPositions.subarray(o, o + 3), (h + trailHead) * 3)
			}
			let ax = position.x
			let ay = position.y
			let az = position.z
			for (let j = 0; j < trailLength; j += 1) {
				const s = (h + ((trailHead - j + trailLength) % trailLength)) * 3
				const v = (h + j) * 6
				trailPos[v] = ax
				trailPos[v + 1] = ay
				trailPos[v + 2] = az
				ax = trailPos[v + 3] = trailHistory[s]
				ay = trailPos[v + 4] = trailHistory[s + 1]
				az = trailPos[v + 5] = trailHistory[s + 2]

				const f0 = trailFade[j]
				const f1 = trailFade[j + 1]
				trailCol[v] = color.r * f0
				trailCol[v + 1] = color.g * f0
				trailCol[v + 2] = color.b * f0
				trailCol[v + 3] = color.r * f1
				trailCol[v + 4] = color.g * f1
				trailCol[v + 5] = color.b * f1
			}
		}

		for (const mesh of boidMeshes) {
			mesh.instanceMatrix.needsUpdate = true
			if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
		}
		trailPositions.needsUpdate = true
		trailColors.needsUpdate = true

		// --- Camera: centre on the lead boid's flock and orbit it ---
		const lo = lead * 3
		leadTimer -= delta
		if (leadTimer <= 0) {
			// Hand over to a boid in a nearby flock, so the swoop is a glide
			// across, not a dash to the far side of the world.
			let best = lead
			for (let tries = 0; tries < 20; tries += 1) {
				const c = Math.floor(Math.random() * flockEntityCount)
				const o = c * 3
				const dx = boidPositions[o] - boidPositions[lo]
				const dy = boidPositions[o + 1] - boidPositions[lo + 1]
				const dz = boidPositions[o + 2] - boidPositions[lo + 2]
				const d2 = dx * dx + dy * dy + dz * dz
				best = c
				if (d2 > 300 * 300 && d2 < 900 * 900) break
			}
			lead = best
			leadTimer = 20
		}
		const no = lead * 3
		const leadX = boidPositions[no]
		const leadY = boidPositions[no + 1]
		const leadZ = boidPositions[no + 2]
		// Weight neighbours by a smooth falloff instead of a hard cutoff, so
		// boids drifting in and out of range don't make the centre jump.
		const followRadius2 = 350 * 350
		let weight = 0
		flockCenter.set(0, 0, 0)
		for (let i = 0; i < flockEntityCount; i += 1) {
			const o = i * 3
			const dx = boidPositions[o] - leadX
			const dy = boidPositions[o + 1] - leadY
			const dz = boidPositions[o + 2] - leadZ
			const d2 = dx * dx + dy * dy + dz * dz
			if (d2 < followRadius2) {
				const w = (1 - d2 / followRadius2) ** 2
				flockCenter.x += boidPositions[o] * w
				flockCenter.y += boidPositions[o + 1] * w
				flockCenter.z += boidPositions[o + 2] * w
				weight += w
			}
		}
		// Into world space (the meshes are offset to centre the box).
		flockCenter
			.divideScalar(Math.max(1e-6, weight))
			.sub(position.set(boundary[0] / 2, boundary[1] / 2, boundary[2] / 2))

		orbitAngle += delta * 0.1
		const radius = 420
		if (!cameraPrimed) cameraTarget.copy(flockCenter)
		spring(cameraTarget, cameraTargetVelocity, flockCenter, 1.2, delta)

		cameraGoal.set(
			cameraTarget.x + Math.cos(orbitAngle) * radius,
			cameraTarget.y + 80 + Math.sin(orbitAngle * 0.6) * 120,
			cameraTarget.z + Math.sin(orbitAngle) * radius
		)
		// Keep the camera inside the cloud: from out past the world's edge it
		// would look back at the whole flock and see the shape it's held in.
		// The spring below smooths over the bend this puts in the orbit.
		keepInside(cameraGoal, 0.7)

		if (cameraRef) {
			if (!cameraPrimed) cameraRef.position.copy(cameraGoal)
			spring(cameraRef.position, cameraVelocity, cameraGoal, 1.6, delta)
			cameraRef.lookAt(cameraTarget)
			cameraPrimed = true
		}

		const obstacles = boidsController.getObstacleEntities()
		// Swell in over ~0.1 s, ease out over ~0.4 s.
		const up = 1 - Math.exp(-delta * 10)
		const down = 1 - Math.exp(-delta * 2.5)

		for (let i = 0, l = obstacles.length; i < l; i += 1) {
			const { x, y, z } = obstacles[i]

			// Square the level so quiet bands stay small and busy ones stand out.
			// Drum hits go through the same smoothing, so they swell instead of
			// flashing.
			const level = analyser.sampleHz(bubbleHz[i])
			const target =
				level * level +
				analyser.kick * kickWeight[i] * 0.5 +
				analyser.snare * snareWeight[i] * 0.4 +
				analyser.hat * hatWeight[i] * 0.4
			const p = pulses[i]
			const pulse = (pulses[i] = p + (target - p) * (target > p ? up : down))
			const s = 0.5 + pulse * 1.3
			position.set(x, y, z)
			scale.setScalar(s)
			matrix.compose(position, identity, scale)
			obstacleMesh.setMatrixAt(i, matrix)

			// Quiet bubbles sink dim, busy ones glow their colour, and only the
			// loudest lift toward white.
			samplePalette(bubbleHues[i], color).multiplyScalar(0.15 + pulse * 1.1)
			color.lerp(white, Math.max(0, pulse - 0.7) * 0.6)
			obstacleMesh.setColorAt(i, color)
		}

		// --- Flocking rules from the music ---
		const moodTarget = analyser.energyCurve
		flock.mood +=
			(moodTarget - flock.mood) *
			(1 - Math.exp(-delta * (moodTarget > flock.mood ? 1.5 : 0.5)))
		flock.scatter = Math.max(
			flock.scatter * Math.exp(-delta * 4),
			analyser.kickOnset ? analyser.kick : 0
		)

		const { mood, scatter } = flock
		// The music only nudges the original balance (alignment 4, cohesion 4,
		// speed 3), keeping alignment at least as strong as cohesion so the
		// flock always moves together.
		boidsController.maxEntitySpeed = 3 + mood * 2 + scatter * 1.5
		boidsController.aligmentWeight = 4 + mood * 2
		boidsController.cohesionWeight = 4 - mood
		boidsController.separationWeight = 2.3 + scatter * 4

		// Bubbles pulsing hard pull nearby boids into orbit around them.
		const pulls = boidsController.obstaclePulls
		for (let i = 0, l = pulls.length; i < l; i += 1) {
			pulls[i] = Math.min(1, Math.max(0, (pulses[i] - 0.3) / 0.7))
		}

		const glowTarget = analyser.energyCurve * 0.8 + analyser.kick * 0.6
		glow +=
			(glowTarget - glow) *
			(1 - Math.exp(-delta * (glowTarget > glow ? 4 : 1.5)))
		bloomIntensity.value = 0.3 + glow

		obstacleMesh.instanceMatrix.needsUpdate = true
		if (obstacleMesh.instanceColor) {
			obstacleMesh.instanceColor.needsUpdate = true
		}
	})

	const { scene } = useThrelte()

	usePostProcessing(({ scene, camera }) => {
		const scenePass = pass(scene, camera)
		scenePass.setMRT(
			mrt({
				output,
				emissive,
			})
		)
		// These materials only write bloomIntensity to the MRT, so they must
		// only ever be drawn by this pass: a plain render of them produces an
		// empty WGSL OutputType.
		sphereMaterial.mrtNode = mrt({
			bloomIntensity,
		})

		// A touch of bloom, so the brightest (fastest) boids glow a little.
		boidsMaterial.mrtNode = mrt({
			bloomIntensity: uniform(0.4),
		})
		trailMaterial.mrtNode = mrt({
			bloomIntensity: uniform(0.6),
		})

		const outputPass = scenePass.getTextureNode().toInspector('Color')
		const bloomIntensityPass = scenePass
			.getTextureNode('bloomIntensity')
			.toInspector('Bloom Intensity')
		const bloomPass = bloom(outputPass.mul(bloomIntensityPass))

		return {
			output: outputPass.add(bloomPass),
			dispose: [scenePass, bloomPass],
		}
	})
</script>

<T.PerspectiveCamera
	makeDefault
	bind:ref={cameraRef}
	fov={70}
	near={0.1}
	far={5000}
/>

<T
	is={bodyMesh}
	frustumCulled={false}
	position={[-boundary[0] / 2, -boundary[1] / 2, -boundary[2] / 2]}
>
	<T.ConeGeometry
		args={[0.6, 5, 6]}
		oncreate={(ref) => {
			ref.rotateX(Math.PI / 2)
			ref.scale(1, 0.6, 1)
		}}
	/>
	<T is={boidsMaterial} />
</T>

<T
	is={leftWingMesh}
	frustumCulled={false}
	position={[-boundary[0] / 2, -boundary[1] / 2, -boundary[2] / 2]}
>
	<T is={wingGeometry(-1)} />
	<T is={boidsMaterial} />
</T>

<T
	is={rightWingMesh}
	frustumCulled={false}
	position={[-boundary[0] / 2, -boundary[1] / 2, -boundary[2] / 2]}
>
	<T is={wingGeometry(1)} />
	<T is={boidsMaterial} />
</T>

<T.LineSegments
	frustumCulled={false}
	position={[-boundary[0] / 2, -boundary[1] / 2, -boundary[2] / 2]}
>
	<T is={trailGeometry} />
	<T is={trailMaterial} />
</T.LineSegments>

<T.DirectionalLight
	position={[10, 10, 10]}
	intensity={1}
/>
<T.AmbientLight intensity={2} />

<T
	is={obstacleMesh}
	frustumCulled={false}
	position={[-boundary[0] / 2, -boundary[1] / 2, -boundary[2] / 2]}
>
	<T.SphereGeometry args={[20]} />
	<T
		is={sphereMaterial}
		roughness={0.1}
	/>
</T>

<!-- <T.LineSegments args={[]}>
	<T.EdgesGeometry args={[new BoxGeometry(...boundary)]} />
</T.LineSegments> -->
