<script lang="ts">
	import { T, useTask, useThrelte } from '@threlte/core/webgpu'
	import { useDraco, useGltf, useSuspense } from '@threlte/extras/webgpu'
	// The WebGPU VirtualEnvironment is still a stub in @threlte/extras/webgpu,
	// but the main-entry one works with WebGPURenderer.
	import { VirtualEnvironment } from '@threlte/extras'
	import {
		Box3,
		DoubleSide,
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
	import { useCountdown } from '#lib/hooks/useCountdown.svelte.js'
	import { provideWebcamTexture } from '#lib/hooks/useWebcamTexture.svelte.js'
	import { Channel, Director } from './director'
	import { createCards } from './cards'
	import EmojiConfetti from './EmojiConfetti.svelte'
	import { heap } from './heap'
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
	const cards = createCards()
	const countdown = useCountdown()

	// "Old Television" by Nathan Sioui, CC BY 4.0 (credited on the about page).
	const suspend = useSuspense()
	const dracoLoader = useDraco('/draco/')
	const gltf = suspend(useGltf('/glb/old_television.glb', { dracoLoader }))

	// Background and fog share a colour so the floor fades out with no horizon.
	const backgroundColor = '#0e0f14'

	$effect(() => {
		scene.fog = new Fog(backgroundColor, 55, 130)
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

	const director = new Director(heap.length)

	$effect(() => {
		director.setAvailable(Channel.Webcam, webcam.state === 'streaming')
	})

	// No pretend New Years while the real one is minutes away
	$effect(() => {
		director.setAvailable(
			Channel.NewYear,
			countdown.displayState !== 'counting'
		)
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

		const { material, uniforms, states } = createTvMaterial(
			sourceMaterial,
			heap.length,
			{ webcam: webcam.texture, signals, cards },
			{ left: -24, right: 24, top: 18.5, bottom: floorY }
		)
		const mesh = new InstancedMesh(geometry, material, heap.length)
		mesh.castShadow = true
		mesh.receiveShadow = true

		const matrix = new Matrix4()
		const quaternion = new Quaternion()
		const point = new Vector3()
		const one = new Vector3(1, 1, 1)

		heap.forEach((placement, i) => {
			point.fromArray(placement.position)
			point.y += floorY
			quaternion.fromArray(placement.quaternion)
			mesh.setMatrixAt(i, matrix.compose(point, quaternion, one))
		})
		mesh.instanceMatrix.needsUpdate = true
		mesh.computeBoundingSphere()

		return { mesh, uniforms, states }
	})

	$effect(() => {
		const mesh = tvs?.mesh
		return () => {
			// Threlte disposes the mesh, but not what it's made of.
			mesh?.geometry.dispose()
			;(mesh?.material as MeshStandardMaterial | undefined)?.dispose()
		}
	})

	// Frame the whole heap whatever the window's shape: back the camera off
	// until both its width and its height fit, looking slightly down at it.
	const fov = 40
	const heapCenter = new Vector3(-0.3, 7.4, 0)
	const heapHalfWidth = 25.5
	const heapHalfHeight = 12
	const viewDirection = new Vector3(-0.05, 0.15, 1).normalize()

	let camera = $state.raw<PerspectiveCamera>()

	$effect(() => {
		if (!camera) return
		const aspect = $size.width / Math.max(1, $size.height)
		const tan = Math.tan(((fov / 2) * Math.PI) / 180)
		// Measured to the heap's front, which sits ~8 units ahead of its centre.
		const distance =
			Math.max(heapHalfHeight / tan, heapHalfWidth / (tan * aspect)) + 8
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
		[Channel.Eye]: new Color('#ff6f7d'),
		[Channel.Pong]: new Color('#dfeee8'),
		[Channel.Plasma]: new Color('#b04dff'),
		[Channel.Radar]: new Color('#ff7a1c'),
		[Channel.StandBy]: new Color('#3fd0c4'),
		[Channel.NewYear]: new Color('#ffc46b'),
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
	let play = 0
	let bass = 0

	// Neither the TVs nor the lights move, so their shadows are drawn while the
	// scene settles in and then kept: redrawing them was most of the GPU's work.
	const shadowSettle = 2
	let shadowAge = 0

	useTask((delta) => {
		if (tvs) shadowAge += delta
		for (const light of [key, glow]) {
			if (light) light.shadow.autoUpdate = shadowAge < shadowSettle
		}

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
			midnight:
				countdown.displayState === 'finale' ||
				countdown.displayState === 'celebrating'
					? countdown.remaining / 1000
					: undefined,
		})
		if (director.jolt) flash = director.remaining > 0 ? 0.8 : 1

		travel += delta * (0.4 + intensity * 1.6 + analyser.kick * 2)
		play += delta * (0.8 + intensity * 1.2)
		bass += (analyser.bands.bass - bass) * Math.min(1, delta * 12)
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
				(80 + intensity * intensity * 280 + analyser.kick * 140 + flash * 400)
			// Ease, so a set changing channel doesn't make the room jump
			glow.color.lerp(glowMix, 1 - Math.exp(-delta * 6))
			glow.color.lerp(glowFlash, flash * 0.08)
		}

		// Dip the key light a touch on each flash for contrast.
		if (key) key.intensity = keyIntensity * (1 - flash * 0.2)

		if (!tvs) return
		const { uniforms, states } = tvs
		director.sets.forEach((set, i) => {
			states[i].set(set.channel, set.noise, set.power, set.variant)
		})
		uniforms.wall.value = director.wall ? 1 : 0
		uniforms.picture.value = 0.45 + intensity * 0.4 + impulse * 0.25
		uniforms.travel.value = travel
		uniforms.clock.value = time
		uniforms.play.value = play
		uniforms.bass.value = bass
		uniforms.remaining.value = director.remaining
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
			cards.dispose()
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
	position={[-18, 30, 18]}
	color="#ffe2c4"
	intensity={keyIntensity}
	castShadow
	shadow.mapSize.width={4096}
	shadow.mapSize.height={4096}
	shadow.camera.left={-34}
	shadow.camera.right={34}
	shadow.camera.top={34}
	shadow.camera.bottom={-34}
	shadow.camera.near={1}
	shadow.camera.far={90}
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
	position={[2, 7, 22]}
	distance={90}
	castShadow
/>

{#if tvs}
	<T is={tvs.mesh} />
	<EmojiConfetti
		heap={tvs.mesh}
		{floorY}
		falling={countdown.displayState === 'celebrating'}
	/>
{/if}

<!-- Soft contact shadow so the heap sits on the floor rather than floating. -->
<T.Mesh
	rotation.x={-Math.PI / 2}
	position={[0, -2.79, 0]}
	material={contactShadowMaterial}
>
	<T.PlaneGeometry args={[64, 28]} />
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
