<script lang="ts">
	import { provideWebcamTexture } from '#lib/hooks/useWebcamTexture.svelte.js'
	import { T, useTask } from '@threlte/core/webgpu'
	import { createWebcamMotionMaterial } from '#lib/hooks/webcamMotion.svelte.js'
	import { Mesh, DoubleSide } from 'three/webgpu'
	import Lightformer from '#lib/components/Lightformer.svelte'
	import { OrbitControls, Edges } from '@threlte/extras/webgpu'
	import Speaker from './Speaker.svelte'
	import { useAnalyser } from '#lib'
	import { theme } from './theme'

	const webcam = provideWebcamTexture()
	const analyser = useAnalyser()

	const mat = createWebcamMotionMaterial(webcam.texture)

	const floorSize = 100
	const floorMaterial = createWebcamMotionMaterial(webcam.texture, {
		pixelSize: 40,
		smoothing: 0.25,
		strength: 0.1,
		coverage: [24 / floorSize, 18 / floorSize],
	})

	const record = new Mesh()
	const needleShoulder = new Mesh()

	let volume1 = $state(0)
	let volume2 = $state(0)

	useTask((dt) => {
		record.rotation.y -= dt
		needleShoulder.rotation.y -= dt / 1000

		volume1 = analyser.spectrum01[0]
		volume2 = analyser.spectrum01[8]
	})
</script>

<T.PerspectiveCamera
	makeDefault
	position={[2.4, 6.4, 4.8]}
	oncreate={(ref) => {
		ref.lookAt(0, 0, 0)
	}}
>
	<OrbitControls />
</T.PerspectiveCamera>

<T.DirectionalLight
	castShadow
	position={[-4, 5, 6]}
	shadow.mapSize.x={2048}
	shadow.mapSize.y={2048}
/>
<T.AmbientLight />

<T.Mesh
	name="record-player"
	castShadow
	receiveShadow
	position.y={0.3}
>
	<T.BoxGeometry args={[2.8, 0.3, 2.3]} />
	<T.MeshStandardMaterial
		roughness={0.5}
		color={theme.turntable}
	/>
	<Edges color={theme.outline} />

	<T
		is={needleShoulder}
		name="needle-shoulder"
		position.y={0.28}
		position.x={1.15}
		position.z={-0.85}
		rotation.y={-Math.PI / 20}
		castShadow
		receiveShadow
	>
		<T.CylinderGeometry args={[0.1, 0.1, 0.15]} />
		<T.MeshStandardMaterial color={theme.arm} />
		<Edges
			color={theme.outline}
			thresholdAngle={80}
		/>

		<T.Mesh
			rotation.x={Math.PI / 2}
			position.z={0.75}
			castShadow
			receiveShadow
		>
			<T.CylinderGeometry args={[0.05, 0.05, 1.5]} />
			<T.MeshStandardMaterial color={theme.arm} />
			<Edges
				color={theme.outline}
				thresholdAngle={80}
			/>
		</T.Mesh>
	</T>

	<T
		name="record"
		is={record}
		position.y={0.2}
		position.x={0.2}
		castShadow
		receiveShadow
	>
		<T.CylinderGeometry args={[1, 1, 0.02, 128]} />
		<T
			is={mat}
			color="red"
		/>
		<Edges
			color={theme.outline}
			thresholdAngle={80}
		/>

		<T.Mesh
			position.y={0.01}
			castShadow
		>
			<T.CylinderGeometry args={[0.35, 0.35, 0.001, 64]} />
			<T.MeshStandardMaterial
				roughness={0.5}
				side={DoubleSide}
				color={theme.label}
			/>
			<Edges color={theme.outline} />
		</T.Mesh>
	</T>
</T.Mesh>

<T.Mesh
	rotation.x={-Math.PI / 2}
	receiveShadow
>
	<T.PlaneGeometry args={[floorSize, floorSize]} />
	<T
		is={floorMaterial}
		roughness={0.5}
		color={theme.floor}
	/>
</T.Mesh>

<Speaker
	volume={volume1}
	arcs={{ range: [40, 600], drum: 'kick' }}
	position={[-3, 0, 0]}
	rotation.y={Math.PI / 8}
/>

<Speaker
	volume={volume2}
	arcs={{ range: [600, 12_000], drum: 'snare' }}
	position={[3, 0, 0]}
	rotation.y={-Math.PI / 8}
/>

<Lightformer />
