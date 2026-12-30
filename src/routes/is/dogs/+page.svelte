<script lang="ts">
	import {
		Box3,
		DoubleSide,
		Group,
		NeutralToneMapping,
		Vector3,
		type Object3D,
	} from 'three'
	import { T, useTask, useThrelte } from '@threlte/core/webgpu'
	import {
		useDraco,
		useGltf,
		useSuspense,
		OrbitControls,
	} from '@threlte/extras/webgpu'
	// The WebGPU VirtualEnvironment is still a stub in @threlte/extras/webgpu,
	// but the main-entry one works with WebGPURenderer.
	import { VirtualEnvironment } from '@threlte/extras'
	import { Collider, RigidBody, useRapier } from '@threlte/rapier'
	import type { RigidBody as RapierRigidBody } from '@dimforge/rapier3d-compat'
	import { useAnalyser } from '#lib'
	import { provideWebcamTexture } from '#lib/hooks/useWebcamTexture.svelte.js'
	import { createWebcamMotionMaterial } from '#lib/hooks/webcamMotion.svelte.js'

	// Food court rain. A fixed pool of bodies waits out of sight; the music sets
	// how fast they are dropped in, so quiet passages trickle and loud ones pour.
	// Items that fall past the floor sensor go back into the pool. Behind them,
	// soft blobs of the webcam show wherever there is movement.

	const analyser = useAnalyser()
	const { toneMapping, size } = useThrelte()

	// The default AgX tone mapping pulls the foods' flat colours toward grey.
	// Neutral keeps them bright and saturated.
	$effect(() => {
		const previous = toneMapping.current
		toneMapping.set(NeutralToneMapping)
		return () => toneMapping.set(previous)
	})
	const { simulationStage, simulationTask } = useRapier()
	const webcam = provideWebcamTexture()
	const backgroundMaterial = createWebcamMotionMaterial(webcam.texture, {
		style: 'blobs',
		// Ease colours and let motion linger, so the blobs swell and fade
		// rather than flicker.
		smoothing: 0.4,
		persistence: 0.96,
	})

	// ---- Tuning ----
	/** Items dropped per second when the music is silent. */
	const minRate = 0.5
	/** Items dropped per second at full energy. */
	const maxRate = 10
	const spawnY = 10
	const spawnWidth = 7
	const cameraZ = 10
	const fov = 50
	/** Webcam backdrop, 4:3 like the video. */
	const backgroundZ = -6
	const videoAspect = 4 / 3

	/**
	 * Just big enough to fill the view from the camera's starting spot, so
	 * the whole frame shows and only the window's shape crops it.
	 */
	const backgroundSize = $derived.by((): [number, number] => {
		const distance = cameraZ - backgroundZ
		const viewHeight = 2 * distance * Math.tan(((fov / 2) * Math.PI) / 180)
		const viewWidth = viewHeight * ($size.width / Math.max(1, $size.height))
		const height = Math.max(viewHeight, viewWidth / videoAspect)
		return [height * videoAspect, height]
	})

	type HalfExtents = [number, number, number]

	/** Copies of each model in the pool. */
	const copies = 1
	/** Thinnest collider half-size, so flat foods (bacon, cheese) don't tunnel. */
	const minHalfExtent = 0.05

	interface Item {
		object: Object3D
		halfExtents: HalfExtents
		body?: RapierRigidBody
	}

	// Quaternius food pack: every model is a top-level node named after its file,
	// at its own scale.
	const suspend = useSuspense()
	const dracoLoader = useDraco('/draco/')
	const glb = suspend(useGltf('/glb/foods.glb', { dracoLoader }))

	/**
	 * Models sit wherever they were authored, so wrap each one centred on the
	 * origin, where its body's collider is, and fit the collider to its bounds.
	 */
	const kinds = $derived.by(() => {
		if (!$glb) return []
		$glb.scene.updateMatrixWorld(true)
		return $glb.scene.children.map((node) => {
			const model = node.clone()
			const bounds = new Box3().setFromObject(node)
			model.position.sub(bounds.getCenter(new Vector3()))
			const size = bounds.getSize(new Vector3())
			const halfExtents = size
				.multiplyScalar(0.5)
				.max(new Vector3().setScalar(minHalfExtent))
				.toArray()
			return { object: new Group().add(model), halfExtents }
		})
	})

	const items = $derived.by(() => {
		const list: Item[] = []
		for (const kind of kinds) {
			for (let i = 0; i < copies; i += 1) {
				const object = kind.object.clone()
				object.visible = false
				list.push({ object, halfExtents: kind.halfExtents })
			}
		}
		return list
	})

	/** Items waiting to be dropped. */
	let parked: Item[] = []
	/** Items currently falling. */
	const active = new Set<Item>()
	/** Fractional items owed by the spawn rate. */
	let owed = 0
	const park = (item: Item) => {
		active.delete(item)
		item.object.visible = false
		item.body?.setEnabled(false)
		parked.push(item)
	}

	const drop = (item: Item) => {
		const body = item.body
		if (!body) return
		body.setEnabled(true)
		body.setTranslation(
			{
				x: (Math.random() - 0.5) * spawnWidth,
				y: spawnY,
				z: Math.random() - 0.5,
			},
			true
		)
		body.setLinvel({ x: 0, y: 0, z: 0 }, true)
		body.setAngvel(
			{
				x: (Math.random() - 0.5) * 2,
				y: (Math.random() - 0.5) * 2,
				z: (Math.random() - 0.5) * 2,
			},
			true
		)
		item.object.visible = true
		active.add(item)
	}

	const findItem = (body: RapierRigidBody) => {
		for (const item of active) {
			if (item.body?.handle === body.handle) return item
		}
	}

	useTask(
		(dt) => {
			// Spawn rate follows the music.
			const rate = minRate + (maxRate - minRate) * analyser.energyCurve
			owed = Math.min(owed + rate * dt, 3)
			while (owed >= 1 && parked.length > 0) {
				owed -= 1
				// Pick at random so the mix of foods varies.
				const index = Math.floor(Math.random() * parked.length)
				const [item] = parked.splice(index, 1)
				if (item) drop(item)
			}
		},
		// Run just before the physics step. A body teleported in `drop` is then
		// picked up by this step; teleporting after it would render one frame at
		// the stale (parked, scene centre) position, which strobes.
		{ stage: simulationStage, before: simulationTask }
	)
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

<!-- Studio softboxes: soft all-round fill and glossy highlights on the food. -->
<VirtualEnvironment frames={1}>
	{@render softbox([-8, 10, 10], [12, 8], [2.4, 2.2, 1.9])}
	{@render softbox([10, 2, 6], [4, 10], [1.1, 1.2, 1.4])}
	{@render softbox([2, 6, -10], [10, 4], [1.4, 1.4, 1.6])}
	{@render softbox([0, -10, 0], [20, 20], [0.25, 0.2, 0.18])}
</VirtualEnvironment>

<!-- Sky/ground fill so no side goes fully dark. -->
<T.HemisphereLight args={['#dfe8ff', '#5a4030', 0.6]} />

<!-- Warm key from above-left, in front. -->
<T.DirectionalLight
	position={[-6, 10, 8]}
	color="#fff1de"
	intensity={2.5}
/>

<!-- Cool fill from the right. -->
<T.DirectionalLight
	position={[8, 2, 6]}
	color="#cfe0ff"
	intensity={0.8}
/>

<!-- Rim from behind, to pick the food out against the dark webcam backdrop. -->
<T.DirectionalLight
	position={[4, 6, -10]}
	color="#ffffff"
	intensity={2}
/>

<T.PerspectiveCamera
	makeDefault
	{fov}
	position.z={cameraZ}
>
	<OrbitControls />
</T.PerspectiveCamera>

<T.Mesh position.z={backgroundZ}>
	<T.PlaneGeometry args={backgroundSize} />
	<T
		is={backgroundMaterial}
		color="#111"
	/>
</T.Mesh>

{#each items as item (item)}
	<RigidBody
		type="dynamic"
		oncreate={(ref) => {
			item.body = ref
			park(item)
		}}
	>
		<Collider
			shape="cuboid"
			args={item.halfExtents}
		/>

		<T is={item.object} />
	</RigidBody>
{/each}

<T.Group position.y={-18}>
	<Collider
		shape="cuboid"
		sensor
		args={[500, 3, 500]}
		onsensorenter={(event) => {
			if (!event.targetRigidBody) return
			const item = findItem(event.targetRigidBody)
			if (item) park(item)
		}}
	/>
</T.Group>
