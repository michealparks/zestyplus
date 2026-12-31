<script lang="ts">
	import { untrack } from 'svelte'
	import { T, useTask } from '@threlte/core/webgpu'
	import { DoubleSide, Group, Matrix4, Vector3 } from 'three'
	import type { TubeMan } from './tubeman'

	interface Props {
		man: TubeMan
		/** The torso point the face is centered on. */
		index: number
		/** The torso's radius, so the face sits on its surface. */
		radius: number
	}

	const props: Props = $props()

	// Fixed at creation; these props are read once.
	const { man, index, radius } = untrack(() => ({ ...props }))

	const group = new Group()
	const up = new Vector3()
	const side = new Vector3()
	const front = new Vector3()
	const basis = new Matrix4()

	// Depth of the tube's surface at a sideways offset, so each feature
	// sits on the curve rather than floating off it.
	const surface = (x: number) => Math.sqrt(radius * radius - x * x)

	const eyeX = radius * 0.42
	const eyeY = radius * 0.4
	const eyeZ = surface(eyeX)

	useTask(() => {
		const p = man.torso.display
		const f = man.frameAt(index, p)
		up.set(f[0], f[1], f[2])
		side.set(f[3], f[4], f[5])
		front.crossVectors(side, up)
		basis.makeBasis(side, up, front)
		group.quaternion.setFromRotationMatrix(basis)
		group.position.fromArray(p, index * 3)

		// Shrink with the tube as it loses air, like Skin does.
		const full = Math.min(
			Math.max(man.torso.displayInflation[index] / 0.75, 0),
			1
		)
		group.scale.setScalar(0.78 + 0.22 * full)
	})
</script>

<T is={group}>
	<!-- Eyes: big white ovals with pupils looking slightly up. -->
	{#each [-1, 1] as dir (dir)}
		<T.Group
			position={[eyeX * dir, eyeY, eyeZ]}
			rotation.y={dir * Math.asin(eyeX / radius)}
		>
			<T.Mesh
				castShadow
				receiveShadow
				scale={[1, 1.35, 0.45]}
			>
				<T.SphereGeometry args={[radius * 0.38, 20, 14]} />
				<T.MeshStandardMaterial
					color="white"
					roughness={0.4}
				/>
			</T.Mesh>
			<T.Mesh
				castShadow
				receiveShadow
				position={[-dir * radius * 0.05, radius * 0.1, radius * 0.14]}
				scale={[1, 1.2, 0.5]}
			>
				<T.SphereGeometry args={[radius * 0.17, 16, 12]} />
				<T.MeshStandardMaterial
					color="#111"
					roughness={0.3}
				/>
			</T.Mesh>
		</T.Group>
	{/each}

	<!-- A wide, open grin: the lower half of a flattened ball, set into the
	     tube so only its curved front shows. -->
	<T.Mesh
		castShadow
		receiveShadow
		position={[0, -radius * 0.35, radius * 0.8]}
		scale={[1, 0.75, 0.5]}
	>
		<T.SphereGeometry
			args={[radius * 0.7, 28, 10, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2]}
		/>
		<T.MeshStandardMaterial
			color="#1a0505"
			roughness={0.8}
			side={DoubleSide}
		/>
	</T.Mesh>
</T>
