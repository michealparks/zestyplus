<script lang="ts">
	import { Mesh, Vector3 } from 'three'
	import { T, useTask } from '@threlte/core/webgpu'
	import { OrbitControls } from '@threlte/extras/webgpu'
	import { useAnalyser } from '#lib'
	import MirrorFloor from './MirrorFloor.svelte'
	import {
		createBlobMaterial,
		createDropMaterial,
		createUniforms,
		DROP_COUNT,
		SHOCK_COUNT,
	} from './chrome'

	const analyser = useAnalyser()

	const center = new Vector3(0, 1.5, 0)
	const uniforms = createUniforms()
	const blobMaterial = createBlobMaterial(uniforms)
	const dropMaterial = createDropMaterial(uniforms)

	const drops = Array.from({ length: DROP_COUNT }, () => {
		const mesh = new Mesh()
		mesh.visible = false
		return {
			mesh,
			start: new Vector3(),
			axis: new Vector3(),
			size: 0.1,
			reach: 0.6,
			spin: 1,
			age: 0,
			duration: 0,
		}
	})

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

	const fling = () => {
		const drop = drops.find(({ mesh }) => !mesh.visible)
		if (!drop) return

		drop.start.randomDirection()
		// Launch from the top half; the floor is close below
		drop.start.y = Math.abs(drop.start.y)
		drop.axis.randomDirection().cross(drop.start).normalize()
		drop.size = 0.07 + Math.random() * 0.11
		drop.reach = 0.55 + Math.random() * 0.5
		drop.spin = 1 + Math.random() * 1.2
		drop.duration = 1.8 + Math.random() * 1.2
		drop.age = 0
		drop.mesh.scale.setScalar(drop.size)
		drop.mesh.visible = true
	}

	const direction = new Vector3()

	const updateDrops = (delta: number) => {
		const radius = uniforms.radius.value

		drops.forEach((drop, i) => {
			const { mesh, size } = drop
			const bulge = uniforms.bulges[i].value

			drop.age += delta
			if (!mesh.visible || drop.age >= drop.duration) {
				mesh.visible = false
				bulge.w = 0
				return
			}

			// Leaves from inside the blob, swings round it, and sinks back in
			const arc = Math.sin((drop.age / drop.duration) * Math.PI)
			const inside = radius * 0.9 - size
			const distance = inside + (drop.reach + size) * arc

			direction.copy(drop.start).applyAxisAngle(drop.axis, drop.age * drop.spin)
			mesh.position.copy(center).addScaledVector(direction, distance)
			mesh.position.y = Math.max(mesh.position.y, size)

			// The surface reaches for the droplet while it's close
			const gap = Math.max(0, distance - size - radius)
			const pull = Math.min(1, arc * 5) * Math.exp(-gap * 9)
			bulge.set(direction.x, direction.y, direction.z, pull * size * 1.6)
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
			if (analyser.kick > 0.75) fling()
		}
		if (analyser.snareOnset && analyser.snare > 0.8) fling()

		updateDrops(delta)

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
	<T.SphereGeometry args={[1, 192, 128]} />
	<T is={blobMaterial} />
</T.Mesh>

{#each drops as { mesh } (mesh.uuid)}
	<T is={mesh}>
		<T.SphereGeometry args={[1, 32, 24]} />
		<T
			is={dropMaterial}
			dispose={false}
		/>
	</T>
{/each}

<MirrorFloor {uniforms} />
