<script lang="ts">
	import { T, useTask, useThrelte } from '@threlte/core/webgpu'
	import { useGltf, useSuspense } from '@threlte/extras/webgpu'
	// The WebGPU VirtualEnvironment is still a stub in @threlte/extras/webgpu,
	// but the main-entry one works with WebGPURenderer.
	import { VirtualEnvironment } from '@threlte/extras'
	import {
		Box3,
		DoubleSide,
		Euler,
		Fog,
		InstancedMesh,
		Matrix4,
		Mesh,
		MeshStandardMaterial,
		Quaternion,
		Vector3,
		type BufferGeometry,
		Color,
		type DirectionalLight,
		type PerspectiveCamera,
		type PointLight,
	} from 'three/webgpu'
	import { useAnalyser } from '#lib'
	import { provideWebcamTexture } from '#lib/hooks/useWebcamTexture.svelte.js'
	import { Channel, Director } from './director'
	import { createSignals } from './signals'
	import {
		createContactShadowMaterial,
		createFloorMaterial,
		createTvMaterial,
	} from './materials'

	const analyser = useAnalyser()
	const { scene, size } = useThrelte()
	const webcam = provideWebcamTexture()
	const signals = createSignals()

	// "Old Television" by Nathan Sioui, CC BY 4.0 (credited on the about page).
	const suspend = useSuspense()
	const gltf = suspend(useGltf('/glb/old_television.glb'))

	// Background and fog share a colour so the floor fades out with no horizon.
	const backgroundColor = '#0e0f14'

	$effect(() => {
		scene.fog = new Fog(backgroundColor, 30, 90)
		scene.environmentIntensity = 0.45
		return () => {
			scene.fog = null
			scene.environmentIntensity = 1
		}
	})

	const contactShadowMaterial = createContactShadowMaterial()
	const floor = createFloorMaterial()

	const floorY = -2.8
	// The model is ~99 units tall; this makes each set ~4.9 tall.
	const modelScale = 0.05

	type Placement =
		| {
				x: number
				z: number
				/** [tilt (x), turn (y), roll (z)], applied roll, then tilt, then turn. */
				rotation: [number, number, number]
				/** Index of the set this one sits on; the floor if left out. */
				on?: number
		  }
		| {
				/**
				 * Index of an upright set to lean against. This set stands off that
				 * set's right side panel, facing away from it, tipped back so its
				 * top-back edge rests on the panel.
				 */
				leanOn: number
		  }

	// A loose heap of sets: two side by side with one bridging them, one lying
	// on its side, and one leaning back against a neighbour turned side-on.
	// Positions were checked for overlaps; the heap spans x -13.4..14.5.
	// Leaning pose relative to the support (see the placement loop): 33° is
	// the steadiest angle in the window where the set leans in. The offset is
	// [distance from the support's centre, lift to the floor, slide along it].
	const leanTilt = (33 * Math.PI) / 180
	const leanOffset: [number, number, number] = [7.15, 0.221, 0.3]

	const placements: Placement[] = [
		{ x: -3.9, z: 0, rotation: [0, 0.12, 0] },
		{ x: 3.9, z: 0.4, rotation: [0, -0.15, 0] },
		{ x: 0.2, z: -0.1, rotation: [0, 0.06, 0], on: 0 },
		{ x: -8.2, z: 2.5, rotation: [0, 0.1, Math.PI / 2] },
		{ x: 11.5, z: -0.5, rotation: [0, -Math.PI / 2 - 0.12, 0] },
		{ leanOn: 4 },
	]

	const director = new Director(placements.length)

	$effect(() => {
		director.setAvailable(Channel.Webcam, webcam.state === 'streaming')
	})

	const tvs = $derived.by(() => {
		const model = $gltf?.scene
		if (!model) return

		model.updateMatrixWorld(true)
		let source: Mesh | undefined
		model.traverse((child) => {
			if (child instanceof Mesh) source ??= child
		})
		if (!source) return

		// useGltf caches the scene, so build from the loaded material, never
		// from a previous visit's swap.
		const sourceMaterial = (source.userData.sourceMaterial ??= source.material)
		if (!(sourceMaterial instanceof MeshStandardMaterial)) return

		// Bake the model's node transforms into the geometry, then centre it
		// with its base on y = 0 and its screen facing +z.
		const geometry: BufferGeometry = source.geometry.clone()
		geometry.applyMatrix4(source.matrixWorld)
		geometry.scale(modelScale, modelScale, modelScale)
		const measure = () => {
			geometry.computeBoundingBox()
			return geometry.boundingBox?.clone() ?? new Box3()
		}
		const bounds = measure()
		const center = bounds.getCenter(new Vector3())
		geometry.translate(-center.x, -bounds.min.y, -center.z)
		const local = measure()

		const { material, uniforms, states } = createTvMaterial(
			sourceMaterial,
			placements.length,
			{ webcam: webcam.texture, signals },
			{ left: -12.5, right: 14, top: 6.5, bottom: -2.8 }
		)
		const mesh = new InstancedMesh(geometry, material, placements.length)
		mesh.castShadow = true
		mesh.receiveShadow = true

		const tops: number[] = []
		const matrices: Matrix4[] = []
		const quaternion = new Quaternion()
		const euler = new Euler()
		const world = new Box3()
		const one = new Vector3(1, 1, 1)

		placements.forEach((placement, i) => {
			const matrix = new Matrix4()

			if ('leanOn' in placement) {
				// Pose in the support's frame, worked out offline against the
				// model's real mesh rather than its bounding box: turned to face
				// away from the support, tipped back, resting on the floor and
				// touching the support's side panel. The set leans in (its centre
				// of mass is behind its floor contact) only between ~23° and ~38°;
				// past that its tube hump meets the floor and it lies on its back.
				euler.set(-leanTilt, Math.PI / 2, 0, 'YXZ')
				quaternion.setFromEuler(euler)
				matrix
					.compose(new Vector3(...leanOffset), quaternion, one)
					.premultiply(matrices[placement.leanOn])
				matrices[i] = matrix
				mesh.setMatrixAt(i, matrix)
				return
			} else {
				const { x, z, rotation } = placement
				euler.set(...rotation, 'YXZ')
				quaternion.setFromEuler(euler)
				matrix.compose(new Vector3(x, 0, z), quaternion, one)
			}

			// Rest the lowest corner on whatever it sits on.
			world.copy(local).applyMatrix4(matrix)
			const on = 'on' in placement ? placement.on : undefined
			const support = on === undefined ? floorY : tops[on]
			const lift = support - world.min.y
			matrix.elements[13] += lift
			tops[i] = world.max.y + lift
			matrices[i] = matrix
			mesh.setMatrixAt(i, matrix)
		})
		mesh.instanceMatrix.needsUpdate = true
		mesh.computeBoundingSphere()

		return { mesh, uniforms, states }
	})

	$effect(() => {
		const mesh = tvs?.mesh
		return () => {
			mesh?.geometry.dispose()
			;(mesh?.material as MeshStandardMaterial | undefined)?.dispose()
			mesh?.dispose()
		}
	})

	// Frame the whole heap whatever the window's shape: back the camera off
	// until both its width and its height fit, looking slightly down at it.
	const fov = 40
	const heapCenter = new Vector3(0.5, 2.1, 2.5)
	const heapHalfWidth = 15.5
	const heapHalfHeight = 7
	const viewDirection = new Vector3(-0.05, 0.15, 1).normalize()

	let camera = $state.raw<PerspectiveCamera>()

	$effect(() => {
		if (!camera) return
		const aspect = $size.width / Math.max(1, $size.height)
		const tan = Math.tan(((fov / 2) * Math.PI) / 180)
		// Measured to the heap's front, which sits ~7 units ahead of its centre.
		const distance =
			Math.max(heapHalfHeight / tan, heapHalfWidth / (tan * aspect)) + 7
		camera.position.copy(heapCenter).addScaledVector(viewDirection, distance)
		camera.lookAt(heapCenter)
	})

	let glow = $state.raw<PointLight>()
	let key = $state.raw<DirectionalLight>()

	// Room light from the screens: the mix of what they show, white on hits.
	const glowMix = new Color()
	const channelGlow = {
		[Channel.Webcam]: new Color('#9db4ff'),
		[Channel.Scope]: new Color('#2bff62'),
		[Channel.Bars]: new Color('#ff9a2e'),
		[Channel.TestCard]: new Color('#ff4fd0'),
		[Channel.Tunnel]: new Color('#ff3b3b'),
	}
	const glowFlash = new Color('#f2f6ff')
	const keyIntensity = 1.1

	let time = 0
	let intensity = 0
	let impulse = 0
	let flash = 0
	let roll = 0
	let warp = 0
	let warpPhase = 0
	let warpEvent = 0
	let warpCooldown = 2
	let travel = 0
	let cardShift = 0

	useTask((delta) => {
		time += delta

		// Smoothed loudness sets how bright the static burns.
		intensity += (analyser.energyCurve - intensity) * Math.min(1, delta * 10)

		// Hits kick the picture: tearing, colour fringing, a flash.
		if (analyser.onset) {
			impulse = Math.max(impulse, Math.min(1, 0.5 + analyser.onsetStrength))
		}
		impulse *= Math.exp(-delta * 6)

		// The room light gets its own envelope: kicks swell it, other hits a
		// little, and it eases off over about a quarter second.
		if (analyser.kickOnset) flash = Math.max(flash, 0.7)
		if (analyser.onset) {
			flash = Math.max(flash, Math.min(0.6, 0.2 + analyser.onsetStrength * 0.5))
		}
		flash *= Math.exp(-delta * 4)

		// Now and then a strong hit knocks the sets off horizontal hold. The
		// cooldown is random so it feels like a glitch, not a metronome.
		warpCooldown -= delta
		if (
			warpCooldown <= 0 &&
			(analyser.onset || analyser.kickOnset) &&
			analyser.onsetStrength > 0.45
		) {
			warp = Math.min(1, 0.4 + analyser.onsetStrength * 0.6)
			warpEvent = (warpEvent + 1) % 1000
			warpCooldown = 1.5 + Math.random() * 4
		}
		warp *= Math.exp(-delta * 2.5)
		// Bass rolls the bend faster.
		warpPhase += delta * (2 + analyser.bands.bass * 12)

		// Bass speeds up the rolling sync bar.
		roll += delta * (0.05 + analyser.bands.bass * 0.6)

		signals.update(analyser, delta)
		director.update(delta, {
			active: analyser.active,
			hit: analyser.onset || analyser.kickOnset ? analyser.onsetStrength : 0,
			listening: analyser.current !== undefined,
		})

		travel += delta * (0.4 + intensity * 1.6 + analyser.kick * 2)
		if (analyser.kickOnset) cardShift = (cardShift + 1) % 7

		// Average the sets' colours; ones that are off add no light.
		let power = 0
		channelGlow[Channel.Tunnel].setHSL((travel * 0.05) % 1, 1, 0.55)
		glowMix.setRGB(0, 0, 0)
		for (const set of director.sets) {
			const { r, g, b } = channelGlow[set.channel]
			glowMix.r += r * set.power
			glowMix.g += g * set.power
			glowMix.b += b * set.power
			power += set.power
		}
		if (power > 0) glowMix.multiplyScalar(1 / power)
		power /= director.sets.length

		const brightness = 0.12 + intensity + impulse * 0.4 + flash * 0.2

		if (glow) {
			// Dim in silence, swelling with loudness, a soft bloom on hits.
			glow.intensity =
				power *
				(20 + intensity * intensity * 80 + analyser.kick * 40 + flash * 120)
			// Ease, so a set changing channel doesn't make the room jump
			glow.color.lerp(glowMix, 1 - Math.exp(-delta * 6))
			glow.color.lerp(glowFlash, flash * 0.08)
		}

		// Dip the key light a touch on each flash for contrast.
		if (key) key.intensity = keyIntensity * (1 - flash * 0.2)

		if (!tvs) return
		const { uniforms, states } = tvs
		director.sets.forEach((set, i) => {
			states[i].set(set.channel, set.noise, set.power, 0)
		})
		uniforms.wall.value = director.wall ? 1 : 0
		uniforms.picture.value = 0.45 + intensity * 0.4 + impulse * 0.25
		uniforms.travel.value = travel
		uniforms.cardShift.value = cardShift
		uniforms.time.value = time
		uniforms.brightness.value = brightness
		uniforms.tear.value = 0.004 + impulse * 0.08 + analyser.punch * 0.03
		uniforms.chroma.value = analyser.hat * 3 + impulse * 2
		uniforms.roll.value = roll
		uniforms.warp.value = warp
		uniforms.warpPhase.value = warpPhase
		uniforms.warpEvent.value = warpEvent
	})

	$effect(() => {
		return () => {
			signals.dispose()
			contactShadowMaterial.dispose()
			floor.material.dispose()
			floor.reflection.dispose()
		}
	})
</script>

{#snippet softbox(
	position: [number, number, number],
	size: [number, number],
	rgb: [number, number, number]
)}
	<T.Mesh
		{position}
		oncreate={(ref) => ref.lookAt(0, 0, 0)}
	>
		<T.PlaneGeometry args={size} />
		<T.MeshBasicMaterial
			color={rgb}
			side={DoubleSide}
		/>
	</T.Mesh>
{/snippet}

<!-- Studio softboxes, only seen in reflections on the glass, varnish and metal. -->
<VirtualEnvironment frames={3}>
	{@render softbox([-10, 16, 12], [14, 8], [3, 2.6, 2.2])}
	{@render softbox([8, 3, 6], [2, 8], [1.2, 1.3, 1.5])}
	{@render softbox([4, 5, -9], [6, 3], [0.8, 0.9, 1.4])}
	{@render softbox([0, -10, 0], [20, 20], [0.05, 0.05, 0.06])}
</VirtualEnvironment>

<T.PerspectiveCamera
	bind:ref={camera}
	makeDefault
	{fov}
/>

<T.Color
	attach="background"
	args={[backgroundColor]}
/>

<!-- Soft fill: cool from above, warm bounce from the floor. -->
<T.HemisphereLight args={['#8a9ab8', '#2a1e14', 0.3]} />

<!-- Warm key light from above-left; casts the TV's shadow on the floor. -->
<T.DirectionalLight
	bind:ref={key}
	position={[-6, 10, 6]}
	color="#ffe2c4"
	intensity={keyIntensity}
	castShadow
	shadow.mapSize.width={4096}
	shadow.mapSize.height={4096}
	shadow.camera.left={-26}
	shadow.camera.right={26}
	shadow.camera.top={26}
	shadow.camera.bottom={-26}
	shadow.camera.near={1}
	shadow.camera.far={40}
	shadow.bias={-0.0005}
	shadow.normalBias={0.02}
	shadow.radius={4}
/>

<!-- Cool rim light from behind to separate the cabinet from the dark. -->
<T.DirectionalLight
	position={[5, 4, -8]}
	color="#9fb4ff"
	intensity={0.5}
/>

<!-- Light thrown into the room by the screens; driven by the audio. -->
<T.PointLight
	bind:ref={glow}
	position={[3, 3, 12]}
	distance={60}
	castShadow
/>

{#if tvs}
	<T is={tvs.mesh} />
{/if}

<!-- Soft contact shadow so the heap sits on the floor rather than floating. -->
<T.Mesh
	rotation.x={-Math.PI / 2}
	position={[3, -2.79, 2]}
	material={contactShadowMaterial}
>
	<T.PlaneGeometry args={[42, 18]} />
</T.Mesh>

<!-- Floor: large enough that the fog swallows its edges, so it reads as endless.
     Semi-gloss, so the screens' glow reflects in it. -->
<T.Mesh
	rotation.x={-Math.PI / 2}
	position.y={-2.8}
	material={floor.material}
	receiveShadow
	oncreate={(ref) => {
		ref.add(floor.reflection.target)
	}}
>
	<T.PlaneGeometry args={[400, 400]} />
</T.Mesh>
