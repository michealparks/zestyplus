<script lang="ts">
	import { RigidBody as RapierRigidBody } from '@dimforge/rapier3d-compat'
	import type { Vector3Tuple } from 'three'
	import { T, useTask } from '@threlte/core/webgpu'
	import Rope from './Rope.svelte'
	import { OrbitControls } from '@threlte/extras/webgpu'
	import Skin from './Skin.svelte'
	import { Collider, Debug } from '@threlte/rapier'

	const torsoSegments = 20
	const torsoLength = 5
	const armSegments = 8
	const armLength = 3
	const radius = 0.3

	const damping = 2

	const torsoStart: Vector3Tuple = [0, 0, 0]
	const torsoEnd: Vector3Tuple = [0, torsoLength, 0]
	const leftArmEnd: Vector3Tuple = [-armLength, torsoLength, 0]
	const rightArmEnd: Vector3Tuple = [armLength, torsoLength, 0]

	let torsoPositions = $state<Float32Array>()
	let leftArmPositions = $state<Float32Array>()
	let rightArmPositions = $state<Float32Array>()

	let torsoRigidBody = $state<RapierRigidBody>()
	let startLeftArmRigidbody = $state<RapierRigidBody>()
	let startRightArmRigidbody = $state<RapierRigidBody>()

	$effect(() => {
		const id = setInterval(() => {
			if (Math.random() > 0.2) {
				torsoRigidBody?.applyImpulse(
					{
						x: (Math.random() - 0.5) * 0.1,
						y: 0.1,
						z: (Math.random() - 0.5) * 0.1,
					},
					true
				)
			}
		}, 100)
		return () => clearInterval(id)
	})

	// Pin the start of each arm to the top of the torso.
	useTask(() => {
		if (torsoRigidBody === undefined) return

		const translation = torsoRigidBody.translation()
		startLeftArmRigidbody?.setNextKinematicTranslation(translation)
		startRightArmRigidbody?.setNextKinematicTranslation(translation)
	})
</script>

<T.AmbientLight />
<T.DirectionalLight position={[10, 10, 10]} />

<T.PerspectiveCamera
	makeDefault
	position={[0, 0, 20]}
	oncreate={(ref) => ref.lookAt(0, 0, 0)}
>
	<OrbitControls />
</T.PerspectiveCamera>

<Debug />

<!-- torso -->
<Rope
	bind:positions={torsoPositions}
	bind:lastRigidBody={torsoRigidBody}
	ballRadius={0.1}
	ropeStart={torsoStart}
	ropeEnd={torsoEnd}
	length={torsoLength}
	segments={torsoSegments}
	{damping}
/>
<Skin
	{radius}
	count={torsoSegments}
	spacing={torsoLength / (torsoSegments - 1)}
	positions={torsoPositions}
/>

<!-- left arm -->
<Rope
	bind:positions={leftArmPositions}
	bind:startRigidBody={startLeftArmRigidbody}
	ballRadius={0.1}
	ropeStart={torsoEnd}
	ropeEnd={leftArmEnd}
	length={armLength}
	segments={armSegments}
	{damping}
/>
<Skin
	radius={radius * 0.7}
	count={armSegments}
	spacing={armLength / (armSegments - 1)}
	positions={leftArmPositions}
/>

<!-- right arm -->
<Rope
	bind:positions={rightArmPositions}
	bind:startRigidBody={startRightArmRigidbody}
	ballRadius={0.1}
	ropeStart={torsoEnd}
	ropeEnd={rightArmEnd}
	length={armLength}
	segments={armSegments}
	{damping}
/>
<Skin
	radius={radius * 0.7}
	count={armSegments}
	spacing={armLength / (armSegments - 1)}
	positions={rightArmPositions}
/>

<T.Group position={[0, -2, 0]}>
	<Collider
		type="static"
		shape="cuboid"
		args={[10, 2, 10]}
	></Collider>
</T.Group>
