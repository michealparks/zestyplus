<script lang="ts">
	import { disposeOnUnmount } from '#lib/hooks/disposeOnUnmount.svelte.js'
	import { untrack } from 'svelte'
	import { T, useTask } from '@threlte/core/webgpu'
	import {
		Bone,
		CylinderGeometry,
		DoubleSide,
		Float32BufferAttribute,
		Quaternion,
		Skeleton,
		SkinnedMesh,
		Uint16BufferAttribute,
		Vector3,
	} from 'three'

	interface Props {
		/** Number of rope points (one bone per point). */
		count: number
		/** Rest distance between rope points. */
		spacing: number
		radius?: number
		radialSegments?: number
		color?: string
		/** World-space rope point positions, packed xyz. */
		positions: Float32Array | undefined
		/** How full of air each point is, 0..1. Slack sections thin out. */
		inflation?: Float32Array
	}

	const props: Props = $props()

	// Topology is fixed at creation; these props are read once.
	const {
		count: n,
		spacing,
		radius = 0.3,
		radialSegments = 16,
	} = untrack(() => ({ ...props }))

	const height = (n - 1) * spacing
	const halfHeight = height / 2

	// One flat bone per rope point, all direct children of the mesh, so each
	// bone can be driven straight from a world-space rope position.
	const mesh = new SkinnedMesh()
	mesh.frustumCulled = false

	const bones: Bone[] = []
	for (let i = 0; i < n; i += 1) {
		const bone = new Bone()
		bone.position.set(0, -halfHeight + i * spacing, 0)
		mesh.add(bone)
		bones.push(bone)
	}
	mesh.updateMatrixWorld(true)
	const skeleton = new Skeleton(bones)

	const geometry = new CylinderGeometry(
		radius,
		radius,
		height,
		radialSegments,
		(n - 1) * 4,
		true
	)

	// Each vertex is blended between the two bones bracketing its height.
	const skinIndices: number[] = []
	const skinWeights: number[] = []
	const position = geometry.attributes.position
	for (let i = 0; i < position.count; i += 1) {
		const t = (position.getY(i) + halfHeight) / spacing
		const index = Math.min(Math.max(Math.floor(t), 0), n - 2)
		const weight = Math.min(Math.max(t - index, 0), 1)
		skinIndices.push(index, index + 1, 0, 0)
		skinWeights.push(1 - weight, weight, 0, 0)
	}
	geometry.setAttribute('skinIndex', new Uint16BufferAttribute(skinIndices, 4))
	geometry.setAttribute(
		'skinWeight',
		new Float32BufferAttribute(skinWeights, 4)
	)

	mesh.geometry = geometry
	mesh.bind(skeleton)
	disposeOnUnmount(geometry, skeleton)

	const up = new Vector3(0, 1, 0)
	const prev = new Vector3()
	const next = new Vector3()
	const dir = new Vector3()
	const quat = new Quaternion()

	useTask(() => {
		const { positions } = props
		if (positions === undefined) return

		for (let i = 0; i < n; i += 1) {
			const a = Math.max(i - 1, 0) * 3
			const b = Math.min(i + 1, n - 1) * 3
			prev.fromArray(positions, a)
			next.fromArray(positions, b)
			dir.subVectors(next, prev)

			const bone = bones[i]
			bone.position.fromArray(positions, i * 3)

			if (props.inflation !== undefined) {
				// Slacker sections thin out a little, smoothed along the tube
				// so there are no sudden steps.
				const inf = props.inflation
				const near =
					(inf[Math.max(i - 1, 0)] + 2 * inf[i] + inf[Math.min(i + 1, n - 1)]) /
					4
				const full = Math.min(Math.max(near / 0.75, 0), 1)
				const s = 0.78 + 0.22 * full
				bone.scale.set(s, 1, s)
			}

			// Orient each ring along the rope so the tube follows every joint.
			if (dir.lengthSq() > 1e-8) {
				quat.setFromUnitVectors(up, dir.normalize())
				bone.quaternion.copy(quat)
			}
		}
	})
</script>

<T
	is={mesh}
	castShadow
	receiveShadow
>
	<T.MeshStandardMaterial
		color={props.color ?? 'red'}
		side={DoubleSide}
	/>
</T>
