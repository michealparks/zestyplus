<script lang="ts">
	import { Color, Vector2 } from 'three'
	import {
		float,
		mix,
		positionWorld,
		smoothstep,
		vec4,
		vertexColor,
	} from 'three/tsl'
	import { MeshStandardNodeMaterial } from 'three/webgpu'
	import { onMount } from 'svelte'
	import { T, useTask, useThrelte } from '@threlte/core/webgpu'
	import { OrbitControls } from '@threlte/extras/webgpu'
	import MarchingCubes from './MarchingCubes.svelte'
	import { MarchingCube } from './MarchingCube'
	import { MarchingPlane } from './MarchingPlane'
	import {
		planeSurfaceLevel,
		supportsGpuMarchingCubes,
	} from './GpuMarchingCubes'
	import { useAnalyser } from '#lib'
	import Lightformer from '#lib/components/Lightformer.svelte'

	const analyser = useAnalyser()
	const { renderer } = useThrelte()

	// Coloured, see-through shadows need the renderer to record each
	// shadow's colour. It's a renderer-wide setting shared with the other
	// pages, so only turn it on while this page is up.
	onMount(() => {
		const before = renderer.shadowMap.transmitted
		renderer.shadowMap.transmitted = true
		return () => {
			renderer.shadowMap.transmitted = before
		}
	})

	// The WebGL fallback builds the blobs on the CPU, so it gets a coarser grid.
	const resolution = supportsGpuMarchingCubes(renderer) ? 128 : 48
	const count = 28
	// A resting ball rises this often, in seconds. Each rise takes about six
	// seconds, so this sets how many are up at once (about 6 / launchEvery).
	const launchEvery = 0.7
	// A ball's trip, up and back down, runs between these two angles at one
	// radian per second.
	const tripStart = -Math.PI / 2
	const tripEnd = (3 * Math.PI) / 2
	const heightAt = (angle: number) => 0.5 * Math.sin(angle) - 0.5
	const scale = 0.25
	const balls: { marchingCube: MarchingCube }[] = []

	// Stickiness, 0..1: how much of each ball's pull is spread out beyond its
	// edge. Higher means neighbours reach for each other from further away
	// and melt together in thick necks, rather than touching as round balls.
	// Strength is raised to match, so a lone ball keeps its size.
	const stickiness = 0.6
	const isolation = 80
	const { strength: classicStrength, subtract } = new MarchingCube()
	// Squared radius of a lone ball in the classic field.
	const radiusSq = classicStrength / (isolation + subtract)
	const softness = (radiusSq * stickiness) / (1 - stickiness)

	const vec2 = new Vector2()

	// Warm lava-lamp colours, from hot pink through orange to amber, with
	// magenta and violet for depth.
	const palette = [
		'#ff2e63',
		'#ff6b35',
		'#ffb627',
		'#e0249a',
		'#7b2ff7',
		'#ff8fab',
	]

	for (let i = 0; i < count; i += 1) {
		const x = (Math.random() - 0.5) * 2
		const y = (Math.random() - 0.5) * 2
		const position = vec2.set(x, y).multiplyScalar(scale)

		// Each ball is up to 20% bigger or smaller than the classic size.
		const size = 0.8 + Math.random() * 0.4
		const strength =
			(radiusSq * size * size + softness) * (isolation + subtract)
		const marchingCube = new MarchingCube(strength)
		marchingCube.userData.strength = strength
		// A palette colour, nudged a little so no two balls match exactly.
		marchingCube.color
			.set(palette[i % palette.length])
			.offsetHSL((Math.random() - 0.5) * 0.03, 0, (Math.random() - 0.5) * 0.08)
		marchingCube.position.set(position.x, -1, position.y)
		// How strongly this ball reacts to the beat, so they don't all pulse alike.
		marchingCube.userData.response = 0.7 + Math.random() * 0.6

		balls.push({ marchingCube })
	}

	// Start in the middle of things: as many balls in the air as there are once
	// it's been going a while, launched one after another, first ball first.
	const airborne = Math.ceil((tripEnd - tripStart) / launchEvery)
	for (let i = 0; i < airborne; i += 1) {
		const { marchingCube } = balls[i]
		const angle = tripStart + (airborne - 1 - i) * launchEvery
		marchingCube.animating = 'up'
		marchingCube.userData.x = angle
		marchingCube.position.y = heightAt(angle)
	}

	let elapsed = 0
	let impulse = 0
	let kick = 0
	// The pulse passed through two gentle smoothing stages, so it rises and
	// falls in a soft curve with no sudden jumps or corners.
	let pulseHalf = 0
	let pulse = 0
	/** How quickly each smoothing stage follows, per second. */
	const pulseFollow = 9

	useTask((delta) => {
		elapsed += delta

		// Beat pulse: each onset kicks it up, then it eases back down. Kick drums
		// add a steadier throb underneath.
		if (analyser.onset) {
			impulse = Math.max(
				impulse,
				0.4 + Math.min(analyser.onsetStrength, 1) * 0.6
			)
		}
		impulse *= Math.exp(-delta * 5)
		kick += (analyser.kick - kick) * (1 - Math.exp(-delta * 8))

		const follow = 1 - Math.exp(-delta * pulseFollow)
		pulseHalf += (impulse * 0.5 + kick * 0.25 - pulseHalf) * follow
		pulse += (pulseHalf - pulse) * follow

		for (let i = 0; i < count; i += 1) {
			const { marchingCube } = balls[i]

			// Strength sets the blob's size (radius grows with its square root).
			marchingCube.strength =
				marchingCube.userData.strength *
				(1 + pulse * marchingCube.userData.response)

			if (
				elapsed >= launchEvery &&
				analyser.level > 0.001 &&
				marchingCube.animating === ''
			) {
				marchingCube.animating = 'up'
				marchingCube.userData.x = tripStart
				elapsed = 0
				continue
			}

			if (marchingCube.animating) {
				marchingCube.position.y = heightAt(marchingCube.userData.x)
				marchingCube.userData.x += delta
				if (marchingCube.userData.x >= tripEnd) {
					marchingCube.animating = ''
				}
			}
		}
	})

	// The plane blob is what the balls fuse into. Give it the floor's colour
	// and put the real floor's top exactly at the blob's flat top, so the blob
	// is indistinguishable from the floor and only the fused shapes stand out.
	const floorColor = new Color('#040404')
	const floorThickness = 0.1

	const plane = new MarchingPlane('y')
	plane.color = floorColor

	// MarchingCubes is at the origin with scale 2: world = 2 * local. Sit a hair
	// below the blob's top so the two coplanar surfaces don't z-fight.
	const floorTop =
		2 * planeSurfaceLevel(resolution, plane.strength, plane.subtract) - 0.002

	// The blobs are glossy, but anything at floor height is fully matte: a
	// glossy floor mirrors the environment's light panels and glows. The
	// change happens just above the floor, so the plane blob and the real
	// floor (also matte) still match, and only the blobs shine.
	const matte = 1
	const glossy = 0.01
	const blobMaterial = new MeshStandardNodeMaterial({ vertexColors: true })
	const aboveFloor = smoothstep(
		float(floorTop + 0.02),
		float(floorTop + 0.15),
		positionWorld.y
	)
	blobMaterial.roughnessNode = mix(float(matte), float(glossy), aboveFloor)

	// Each ball's shadow is tinted its own colour and only partly blocks the
	// light, like a shadow through coloured glass.
	const shadowStrength = 0.6
	blobMaterial.castShadowNode = vec4(vertexColor().rgb, shadowStrength)
</script>

<T.PerspectiveCamera
	makeDefault
	position.z={15}
	position.y={5}
	zoom={4}
	oncreate={(ref) => ref.lookAt(0, -1, 0)}
>
	<OrbitControls
		autoRotate
		enablePan={false}
		enableRotate={false}
		enableZoom={false}
		target={[0, -1, 0]}
	/>
</T.PerspectiveCamera>

<T.AmbientLight />
<T.DirectionalLight
	intensity={3}
	position={[3, 6, 2]}
	castShadow
	shadow.mapSize.width={1024}
	shadow.mapSize.height={1024}
	shadow.radius={8}
	shadow.camera.left={-4}
	shadow.camera.right={4}
	shadow.camera.top={4}
	shadow.camera.bottom={-4}
	shadow.bias={-0.0005}
/>

<MarchingCubes
	{resolution}
	{isolation}
	{softness}
	castShadow
	receiveShadow
>
	<T is={blobMaterial} />
	{#each balls as { marchingCube } (marchingCube.uuid)}
		<T is={marchingCube} />
	{/each}
	<T is={plane} />
</MarchingCubes>

<T.Mesh
	position={[0, floorTop - floorThickness / 2, 0]}
	receiveShadow
>
	<T.BoxGeometry args={[200, floorThickness, 200]} />
	<!-- Same colour and finish as the plane blob so the two blend. -->
	<T.MeshStandardMaterial
		roughness={matte}
		color={floorColor}
	/>
</T.Mesh>

<!-- No blue panel: the mirror-like floor showed it as a big blue patch. -->
<Lightformer color3="black" />
