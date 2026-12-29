<script lang="ts">
	import {
		Color,
		DirectionalLight,
		Fog,
		InstancedMesh,
		Matrix4,
		PerspectiveCamera,
		Quaternion,
		Vector3,
	} from 'three'
	import { T, useTask, useThrelte } from '@threlte/core/webgpu'
	import { useAnalyser } from '#lib'
	import Lightformer from '#lib/components/Lightformer.svelte'

	// A spectrogram tunnel. Cubes sit in rings around the camera's path. Angle
	// around a ring is frequency: bass on the floor, treble on the ceiling,
	// mirrored left and right. When a ring respawns ahead of the camera it
	// freezes the spectrum of that moment into its cubes, so flying forward is
	// flying through the song's recent history.

	const { scene } = useThrelte()
	const analyser = useAnalyser()

	// ---- Tuning ----
	const rings = 60
	const perRing = 24
	const ringSpacing = 0.8
	const radius = 4.5
	/** How far a loud cube pushes in from the wall. */
	const inwardPush = 1.8
	const minHz = 30
	const maxHz = 12_000
	const baseSpeed = 7
	/** Extra speed at full level. Eased slowly so the motion never lurches. */
	const levelSpeed = 3
	const baseFov = 70
	/** Cubes lit per hat hit. */
	const hatFlashes = 6
	/** Rebase all z values once the camera has gone this far, for precision. */
	const rebaseDistance = 1000

	// Palette: burnt orange on the floor (bass) towards magenta on the ceiling.
	const baseHue = new Color('#C84C09').getHSL({ h: 0, s: 0, l: 0 }).h
	const hueRange = -0.17

	const count = rings * perRing

	$effect(() => {
		scene.fog = new Fog('#000', 4, rings * ringSpacing - 4)
		return () => (scene.fog = null)
	})

	const mesh = new InstancedMesh(undefined, undefined, count)
	mesh.name = 'cubes'
	mesh.frustumCulled = false

	// ---- Per-ring state ----
	const ringZ = new Float32Array(rings)
	const ringTwist = new Float32Array(rings)

	// ---- Per-cube state ----
	/** Spectrum level frozen when the ring spawned. */
	const levels = new Float32Array(count)
	/** Base colour frozen when the ring spawned. */
	const baseColors = new Float32Array(count * 3)
	const rotations = new Float32Array(count * 4)
	const spinAxes = new Float32Array(count * 3)
	const spin = new Float32Array(count)
	/** Random scatter so cubes do not line up along the tunnel. */
	const jitterAngle = new Float32Array(count)
	const jitterRadius = new Float32Array(count)
	const jitterZ = new Float32Array(count)
	const sizeVariance = new Float32Array(count)
	const flash = new Float32Array(count)

	/** Distance from the floor along the ring, 0 (bass) to 1 (treble). */
	const freqOf = (k: number) => {
		const u = k / perRing
		return Math.min(u, 1 - u) * 2
	}

	const hzOf = (d: number) => minHz * Math.pow(maxHz / minHz, d)

	const position = new Vector3()
	const quaternion = new Quaternion()
	const step = new Quaternion()
	const axis = new Vector3()
	const scale = new Vector3()
	const matrix = new Matrix4()
	const color = new Color()
	const white = new Color(1, 1, 1)

	let frontZ = 0
	let twist = 0
	let hueDrift = 0

	const spawnRing = (r: number, z: number, seed = false) => {
		ringZ[r] = z
		ringTwist[r] = twist

		for (let k = 0; k < perRing; k += 1) {
			const i = r * perRing + k
			const d = freqOf(k)
			const level = seed ? Math.random() * 0.08 : analyser.sampleHz(hzOf(d))

			levels[i] = level

			color.setHSL(
				(((baseHue + d * hueRange + hueDrift) % 1) + 1) % 1,
				0.9,
				0.12 + level * 0.45
			)
			baseColors[i * 3] = color.r
			baseColors[i * 3 + 1] = color.g
			baseColors[i * 3 + 2] = color.b

			spin[i] = 0
			jitterAngle[i] = (Math.random() - 0.5) * ((Math.PI * 2) / perRing) * 1.6
			jitterRadius[i] = (Math.random() - 0.5) * 1.4
			jitterZ[i] = (Math.random() - 0.5) * ringSpacing * 2.5
			sizeVariance[i] = 0.7 + Math.random() * 0.6
			flash[i] = 0
		}
	}

	for (let i = 0; i < count; i += 1) {
		quaternion.random().toArray(rotations, i * 4)
		axis.randomDirection().toArray(spinAxes, i * 3)
	}

	for (let r = 0; r < rings; r += 1) {
		frontZ = -1 - r * ringSpacing
		spawnRing(r, frontZ, true)
	}

	const light = new DirectionalLight()

	$effect(() => {
		scene.add(light.target)
		return () => {
			scene.remove(light.target)
		}
	})

	let camera = $state.raw<PerspectiveCamera>()

	let speed = baseSpeed
	let roll = 0

	useTask((delta) => {
		if (!camera) return

		// ---- Global drift: the tunnel slowly spirals and shifts hue ----
		twist += delta * (0.04 + analyser.slowLevel * 0.25)
		hueDrift += delta * 0.004 * (1 + analyser.slowLevel * 3)

		// ---- Camera: steady glide, speed eases with the overall level ----
		const targetSpeed = baseSpeed + analyser.slowLevel * levelSpeed
		speed += (targetSpeed - speed) * Math.min(1, delta * 0.5)
		camera.position.z -= delta * speed

		roll += delta * 0.03
		camera.rotation.set(0, 0, Math.sin(roll) * 0.12)

		const camZ = camera.position.z

		light.position.set(2, 3, camZ + 2)
		light.target.position.set(0, 0, camZ - 10)

		// ---- Recycle rings that are behind the camera ----
		for (let r = 0; r < rings; r += 1) {
			if (ringZ[r] > camZ + 2) {
				frontZ -= ringSpacing
				spawnRing(r, frontZ)
			}
		}

		// ---- Snare: nearby cubes spin ----
		if (analyser.snareOnset) {
			for (let r = 0; r < rings; r += 1) {
				const ahead = camZ - ringZ[r]
				if (ahead < 0 || ahead > 16) continue

				for (let k = 0; k < perRing; k += 1) {
					spin[r * perRing + k] += 3 + Math.random() * 5
				}
			}
		}

		// ---- Hat: a few random cubes flash ----
		if (analyser.hatOnset) {
			for (let n = 0; n < hatFlashes; n += 1) {
				const i = Math.floor(Math.random() * count)
				const ahead = camZ - ringZ[Math.floor(i / perRing)]
				if (ahead > 3 && ahead < 25) flash[i] = 1
			}
		}

		const pulse = 1 + analyser.kick * 0.08
		const glow = 1 + analyser.kick * 0.4
		const spinDecay = Math.exp(-delta * 2.5)
		const flashDecay = Math.exp(-delta * 5)

		for (let r = 0; r < rings; r += 1) {
			const z = ringZ[r]
			const ringAngle = ringTwist[r]

			for (let k = 0; k < perRing; k += 1) {
				const i = r * perRing + k
				const level = levels[i]

				// Start at the floor and go around.
				const angle =
					-Math.PI / 2 +
					(k / perRing) * Math.PI * 2 +
					ringAngle +
					jitterAngle[i]
				const rad = radius + jitterRadius[i] - level * inwardPush
				position.set(
					Math.cos(angle) * rad,
					Math.sin(angle) * rad,
					z + jitterZ[i]
				)

				spin[i] *= spinDecay
				quaternion.fromArray(rotations, i * 4)
				axis.fromArray(spinAxes, i * 3)
				step.setFromAxisAngle(axis, delta * (0.2 + spin[i]))
				quaternion.multiply(step).toArray(rotations, i * 4)

				scale.setScalar((0.22 + level * 1.1) * sizeVariance[i] * pulse)

				matrix.compose(position, quaternion, scale)
				mesh.setMatrixAt(i, matrix)

				flash[i] *= flashDecay
				const f = flash[i]
				color.setRGB(
					baseColors[i * 3] * glow,
					baseColors[i * 3 + 1] * glow,
					baseColors[i * 3 + 2] * glow
				)
				if (f > 0.001) {
					color.lerp(white, f)
					color.multiplyScalar(1 + f * 3)
				}
				mesh.setColorAt(i, color)
			}
		}

		mesh.instanceMatrix.needsUpdate = true
		if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true

		// ---- Keep z values small so float precision holds up ----
		if (camZ < -rebaseDistance) {
			camera.position.z += rebaseDistance
			frontZ += rebaseDistance
			for (let r = 0; r < rings; r += 1) ringZ[r] += rebaseDistance
		}
	})
</script>

<T.PerspectiveCamera
	makeDefault
	bind:ref={camera}
	fov={baseFov}
	far={rings * ringSpacing + 10}
	position={[0, 0, 0]}
/>

<T
	is={light}
	intensity={0.8}
/>

<T.AmbientLight intensity={0.4} />

<T is={mesh}>
	<T.BoxGeometry />
	<T.MeshStandardMaterial
		roughness={0.15}
		metalness={0.2}
	/>
</T>

<Lightformer />
