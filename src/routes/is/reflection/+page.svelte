<script lang="ts">
	import { Vector3 } from 'three'
	import { T, useTask } from '@threlte/core/webgpu'
	import { OrbitControls } from '@threlte/extras/webgpu'
	import { useAnalyser } from '#lib'
	import MirrorFloor from './MirrorFloor.svelte'
	import {
		createBlobMaterial,
		createUniforms,
		SHOCK_COUNT,
		SPIKE_COUNT,
	} from './chrome'

	const analyser = useAnalyser()

	const center = new Vector3(0, 1.5, 0)
	const uniforms = createUniforms()
	const blobMaterial = createBlobMaterial(uniforms)

	/** Spikes erupt in clusters: a tall one ringed by shorter ones. */
	const CLUSTER_SIZE = 7
	/** Seconds until a cluster has sunk back and can erupt again. */
	const SETTLE_TIME = 1.2
	const STIFFNESS = 260
	const DAMPING = 11

	const spikes = Array.from({ length: SPIKE_COUNT }, () => ({
		peak: 0,
		age: SETTLE_TIME,
		velocity: 0,
	}))

	/** Frame-rate independent easing towards a target. */
	const ease = (from: number, to: number, rate: number, delta: number) =>
		from + (to - from) * (1 - Math.exp(-rate * delta))

	let nextShock = 0
	const punch = (strength: number) => {
		const shock = uniforms.shocks[nextShock].value
		const direction = new Vector3().randomDirection()
		shock.set(direction.x, direction.y, direction.z, strength)
		uniforms.shockAges[nextShock].value = 0
		nextShock = (nextShock + 1) % SHOCK_COUNT
	}

	const axis = new Vector3()
	const side = new Vector3()

	const erupt = (strength: number) => {
		// Clusters erupt as one, so the first spike speaks for the rest
		let first = 0
		while (first < SPIKE_COUNT && spikes[first].age < SETTLE_TIME) {
			first += CLUSTER_SIZE
		}
		if (first >= SPIKE_COUNT) return

		// Long spikes would stab the floor below, or leave the frame above
		axis.randomDirection()
		axis.y = Math.min(Math.max(axis.y, 0), 0.7)
		axis.normalize()
		side.randomDirection().cross(axis).normalize()

		for (let i = 0; i < CLUSTER_SIZE; i += 1) {
			const spike = spikes[first + i]
			const value = uniforms.spikes[first + i].value
			const main = i === 0
			const spread = main ? 0 : 0.42 + Math.random() * 0.2

			side.applyAxisAngle(axis, (Math.PI * 2) / (CLUSTER_SIZE - 1))
			const x = Math.cos(spread)
			const y = Math.sin(spread)
			value.set(
				axis.x * x + side.x * y,
				axis.y * x + side.y * y,
				axis.z * x + side.z * y,
				0
			)

			spike.peak =
				strength *
				(main ? 0.75 + Math.random() * 0.2 : 0.3 + Math.random() * 0.25)
			// The ring follows the main spike out
			spike.age = main ? 0 : -0.02 - Math.random() * 0.05
			spike.velocity = 0
		}
	}

	const updateSpikes = (delta: number) => {
		// A long frame would blow up the spring
		const step = Math.min(delta, 1 / 30)

		spikes.forEach((spike, i) => {
			const { value } = uniforms.spikes[i]

			spike.age += step
			if (spike.age < 0) return
			if (spike.age >= SETTLE_TIME) {
				value.w = 0
				return
			}

			// Springs after a target that shoots up, then melts away
			const target = spike.peak * Math.exp(-spike.age * 4.5)
			spike.velocity +=
				((target - value.w) * STIFFNESS - spike.velocity * DAMPING) * step
			value.w += spike.velocity * step
		})
	}

	let swell = 0
	let brightness = 0.5
	let orbit = 0
	let elapsed = 0

	useTask((delta) => {
		const { bands, kick, energyCurve, active } = analyser

		elapsed += delta
		uniforms.time.value += delta * (0.5 + energyCurve * 1.5)

		swell = ease(swell, bands.bass, 10, delta)
		uniforms.radius.value = 1 + swell * 0.18 + kick * 0.06

		// Both settle to zero in silence, leaving a perfect sphere
		uniforms.ripple.value = ease(
			uniforms.ripple.value,
			active ? 0.12 + (bands.lowMid + bands.mid) * 0.3 : 0,
			active ? 4 : 1.2,
			delta
		)
		uniforms.shiver.value = ease(
			uniforms.shiver.value,
			analyser.hat * 0.035,
			18,
			delta
		)

		for (const age of uniforms.shockAges) age.value += delta

		if (analyser.kickOnset) {
			punch(0.07 + analyser.kick * 0.09)
			if (analyser.kick > 0.75) erupt(analyser.kick)
		}
		if (analyser.snareOnset && analyser.snare > 0.8) erupt(analyser.snare)

		updateSpikes(delta)

		// Dark sounds lean red and amber, bright ones blue and violet
		if (active) {
			const octaves = Math.log2(Math.max(analyser.centroidHz, 250) / 250)
			brightness = ease(brightness, Math.min(1, octaves / 5), 1.5, delta)
		}
		const hue = brightness * 0.75 + Math.sin(elapsed * 0.1) * 0.08 + 1

		orbit += delta * (0.25 + energyCurve * 0.9)
		uniforms.glow.value = 0.8 + kick * 0.9 + energyCurve * 0.3

		uniforms.lights.forEach((light, i) => {
			const angle = orbit * (i === 1 ? -0.7 : 1) + (i * Math.PI * 2) / 3
			const height = Math.sin(orbit * 0.6 + i * 2) * 0.35 + 0.15
			light.direction.value
				.set(Math.cos(angle), height, Math.sin(angle))
				.normalize()
			light.color.value.setHSL((hue + i * 0.17) % 1, 1, i === 2 ? 0.7 : 0.5)
		})
	})
</script>

<T.PerspectiveCamera
	makeDefault
	position={[0, 1.9, 7.6]}
	fov={45}
>
	<OrbitControls
		enablePan={false}
		enableZoom={false}
		target={[0, 0.3, 0]}
		minPolarAngle={Math.PI / 4}
		maxPolarAngle={Math.PI / 2 - 0.05}
	/>
</T.PerspectiveCamera>

<T.Mesh position={center.toArray()}>
	<T.SphereGeometry args={[1, 384, 256]} />
	<T is={blobMaterial} />
</T.Mesh>

<MirrorFloor {uniforms} />
