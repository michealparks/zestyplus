<script lang="ts">
	import { provideWebcamTexture } from '#lib/hooks/useWebcamTexture.svelte.js'
	import { T } from '@threlte/core/webgpu'
	import { createWebcamMotionMaterial } from '#lib/hooks/webcamMotion.svelte.js'
	import { Group, Mesh, DoubleSide } from 'three/webgpu'
	import Lightformer from '#lib/components/Lightformer.svelte'
	import { OrbitControls, Edges } from '@threlte/extras/webgpu'
	import Speaker from './Speaker.svelte'
	import { theme } from './theme'
	import { useTurntable } from './turntable.svelte'

	const webcam = provideWebcamTexture()

	const mat = createWebcamMotionMaterial(webcam.texture)

	const floorSize = 100
	const floorMaterial = createWebcamMotionMaterial(webcam.texture, {
		pixelSize: 40,
		smoothing: 0.25,
		strength: 0.1,
		coverage: [24 / floorSize, 18 / floorSize],
	})

	const record = new Mesh()
	const warp = new Group()
	const needleShoulder = new Mesh()

	const turntable = useTurntable({ record, warp, arm: needleShoulder })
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
		is={warp}
		position.y={0.2}
		position.x={0.2}
	>
		<T
			name="record"
			is={record}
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

			<!-- Spectrum rings, lightly over the image on the vinyl -->
			{#each turntable.rings as ring (ring.mesh.uuid)}
				<T is={ring.mesh} />
			{/each}
		</T>
	</T>

	<!-- Power light -->
	<T.Mesh position={[-1.2, 0.165, 0.95]}>
		<T.CylinderGeometry args={[0.045, 0.045, 0.03, 24]} />
		<T is={turntable.ledMaterial} />
		<Edges color={theme.outline} />
	</T.Mesh>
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
	arcs={{ range: [40, 600], drum: 'kick' }}
	position={[-3, 0, 0]}
	rotation.y={Math.PI / 8}
/>

<Speaker
	arcs={{ range: [600, 12_000], drum: 'snare' }}
	position={[3, 0, 0]}
	rotation.y={-Math.PI / 8}
/>

<Lightformer />
