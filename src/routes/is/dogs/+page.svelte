<script lang="ts">
	import type { Object3D } from 'three'
	import { T, useTask } from '@threlte/core/webgpu'
	import { useGltf, useSuspense, OrbitControls } from '@threlte/extras/webgpu'
	import { Collider, RigidBody, useRapier } from '@threlte/rapier'
	import type { RigidBody as RapierRigidBody } from '@dimforge/rapier3d-compat'
	import { useAnalyser } from '#lib'
	import { provideWebcamTexture } from '#lib/hooks/useWebcamTexture.svelte.js'
	import { createWebcamMotionMaterial } from '#lib/hooks/webcamMotion.svelte.js'

	// Food court rain. A fixed pool of bodies waits out of sight; the music sets
	// how fast they are dropped in, so quiet passages trickle and loud ones pour.
	// Items that fall past the floor sensor go back into the pool. Behind them,
	// a pixelated webcam shows wherever there is movement.

	const analyser = useAnalyser()
	const { simulationStage, simulationTask } = useRapier()
	const webcam = provideWebcamTexture()
	const backgroundMaterial = createWebcamMotionMaterial(webcam.texture)

	// ---- Tuning ----
	/** Items dropped per second when the music is silent. */
	const minRate = 0.5
	/** Items dropped per second at full energy. */
	const maxRate = 10
	const spawnY = 10
	const spawnWidth = 7
	/** Webcam backdrop, 4:3 like the video, sized to fill the view. */
	const backgroundZ = -6
	const backgroundSize: [number, number] = [40, 30]

	type HalfExtents = [number, number, number]

	const kinds: { node: string; count: number; halfExtents: HalfExtents }[] = [
		{ node: 'HotDog', count: 16, halfExtents: [0.5, 1, 0.5] },
		{ node: 'Pizza', count: 16, halfExtents: [0.5, 0.5, 0.5] },
		{ node: 'Water', count: 8, halfExtents: [0.5, 0.5, 0.5] },
		{ node: 'Pepsi', count: 8, halfExtents: [0.5, 0.5, 0.5] },
	]

	interface Item {
		object: Object3D
		halfExtents: HalfExtents
		body?: RapierRigidBody
	}

	const suspend = useSuspense()
	const glb = suspend(useGltf('/glb/Costco.glb'))

	const items = $derived.by(() => {
		if (!$glb) return []
		const list: Item[] = []
		for (const kind of kinds) {
			for (let i = 0; i < kind.count; i += 1) {
				const object = $glb.nodes[kind.node].clone()
				object.visible = false
				list.push({
					object,
					halfExtents: kind.halfExtents,
				})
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

<T.AmbientLight />
<T.DirectionalLight />

<T.PerspectiveCamera
	makeDefault
	position.z={10}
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
