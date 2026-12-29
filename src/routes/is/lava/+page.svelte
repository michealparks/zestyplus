<script lang="ts">
	import { Color, Vector2 } from 'three'
	import { T, useTask } from '@threlte/core/webgpu'
	import { OrbitControls } from '@threlte/extras/webgpu'
	import MarchingCubes from './MarchingCubes.svelte'
	import { MarchingCube } from './MarchingCube'
	import { MarchingPlane } from './MarchingPlane'
	import { planeSurfaceLevel } from './GpuMarchingCubes'
	import { useAnalyser } from '#lib'
	import Lightformer from '#lib/components/Lightformer.svelte'

	const analyser = useAnalyser()

	const resolution = 128
	const count = 20
	const scale = 0.2
	const balls: { marchingCube: MarchingCube }[] = []

	const vec2 = new Vector2()

	for (let i = 0; i < count; i += 1) {
		const x = (Math.random() - 0.5) * 2
		const y = (Math.random() - 0.5) * 2
		const position = vec2.set(x, y).multiplyScalar(scale)

		const marchingCube = new MarchingCube()
		marchingCube.color.setRGB(Math.random(), Math.random(), Math.random())
		marchingCube.position.set(position.x, -1, position.y)
		// How strongly this ball reacts to the beat, so they don't all pulse alike.
		marchingCube.userData.response = 0.7 + Math.random() * 0.6

		balls.push({ marchingCube })
	}

	const baseStrength = new MarchingCube().strength

	let elapsed = 0
	let impulse = 0
	let kick = 0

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
		impulse *= Math.exp(-delta * 8)
		kick += (analyser.kick - kick) * Math.min(1, delta * 20)

		const pulse = impulse * 0.5 + kick * 0.25

		for (let i = 0; i < count; i += 1) {
			const { marchingCube } = balls[i]

			// Strength sets the blob's size (radius grows with its square root).
			marchingCube.strength =
				baseStrength * (1 + pulse * marchingCube.userData.response)

			if (
				elapsed >= 1 &&
				analyser.level > 0.001 &&
				marchingCube.animating === ''
			) {
				marchingCube.animating = 'up'
				marchingCube.userData.x = -Math.PI / 2
				elapsed = 0
				continue
			}

			if (marchingCube.animating) {
				marchingCube.position.y = 0.5 * Math.sin(marchingCube.userData.x) - 0.5
				marchingCube.userData.x += delta
				if (marchingCube.userData.x >= (3 * Math.PI) / 2) {
					marchingCube.animating = ''
				}
			}
		}
	})

	// The plane blob is what the balls fuse into. Give it the floor's colour
	// and put the real floor's top exactly at the blob's flat top, so the blob
	// is indistinguishable from the floor and only the fused shapes stand out.
	const floorColor = new Color('#111111')
	const floorThickness = 0.1

	const plane = new MarchingPlane('y')
	plane.color = floorColor

	// MarchingCubes is at the origin with scale 2: world = 2 * local. Sit a hair
	// below the blob's top so the two coplanar surfaces don't z-fight.
	const floorTop =
		2 * planeSurfaceLevel(resolution, plane.strength, plane.subtract) - 0.002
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
	shadow.mapSize.width={2048}
	shadow.mapSize.height={2048}
	shadow.camera.left={-4}
	shadow.camera.right={4}
	shadow.camera.top={4}
	shadow.camera.bottom={-4}
	shadow.bias={-0.0005}
/>

<MarchingCubes
	{resolution}
	castShadow
	receiveShadow
>
	<T.MeshStandardMaterial
		vertexColors
		roughness={0.01}
	/>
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
	<!-- Same colour and finish as the blobs so the plane blob blends in. -->
	<T.MeshStandardMaterial
		roughness={0.01}
		color={floorColor}
	/>
</T.Mesh>

<Lightformer />
