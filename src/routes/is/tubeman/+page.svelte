<script lang="ts">
	import { T, useTask } from '@threlte/core/webgpu'
	import { OrbitControls } from '@threlte/extras/webgpu'
	import { useAnalyser } from '#lib'
	import Skin from './Skin.svelte'
	import { TubeMan } from './tubeman'

	const radius = 0.3

	const analyser = useAnalyser()
	const man = new TubeMan()
	const { torso, leftArm, rightArm } = man

	useTask((dt) => {
		man.update(dt, {
			bass: analyser.sampleHz(70),
			kick: analyser.kick,
			active: analyser.active,
		})
	})
</script>

<T.AmbientLight />
<T.DirectionalLight position={[10, 10, 10]} />

<T.PerspectiveCamera
	makeDefault
	position={[0, 3.5, 11]}
>
	<OrbitControls target={[0, 3, 0]} />
</T.PerspectiveCamera>

<!-- The fan the tube is mounted on. -->
<T.Mesh position.y={-0.25}>
	<T.CylinderGeometry args={[radius * 1.6, radius * 1.8, 0.5, 24]} />
	<T.MeshStandardMaterial
		color="#222"
		roughness={0.6}
	/>
</T.Mesh>

<Skin
	{radius}
	count={torso.count}
	spacing={torso.segment}
	positions={torso.positions}
/>
<Skin
	radius={radius * 0.7}
	count={leftArm.count}
	spacing={leftArm.segment}
	positions={leftArm.positions}
/>
<Skin
	radius={radius * 0.7}
	count={rightArm.count}
	spacing={rightArm.segment}
	positions={rightArm.positions}
/>
