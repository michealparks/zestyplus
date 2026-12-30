<script lang="ts">
	import { untrack } from 'svelte'
	import { T, useTask } from '@threlte/core/webgpu'
	import { useAnalyser } from '#lib'
	import Face from './Face.svelte'
	import Skin from './Skin.svelte'
	import { TubeMan, type TubeManOptions } from './tubeman'

	interface Props {
		/** Where the fan stands, as x, y, z. */
		position?: [number, number, number]
		/** Which way he faces, in radians around the vertical. */
		rotation?: number
		color?: string
		/** Shape options, read once when he's created. */
		options?: TubeManOptions
	}

	const props: Props = $props()

	// The simulation's shape is fixed at creation.
	const man = new TubeMan(untrack(() => props.options))
	const { torso, leftArm, rightArm, torsoRadius, armRadius } = man

	const analyser = useAnalyser()

	useTask((dt) => {
		man.update(dt, {
			bass: analyser.sampleHz(70),
			kick: analyser.kick,
			energy: analyser.energyCurve,
			kickOnset: analyser.kickOnset,
			snareOnset: analyser.snareOnset,
			active: analyser.active,
		})
	})
</script>

<!-- The simulation runs with the fan at the origin; this group places it. -->
<T.Group
	position={props.position ?? [0, 0, 0]}
	rotation.y={props.rotation ?? 0}
>
	<!-- The fan the tube is mounted on. -->
	<T.Mesh position.y={-0.25}>
		<T.CylinderGeometry
			args={[torsoRadius * 1.6, torsoRadius * 1.8, 0.5, 24]}
		/>
		<T.MeshStandardMaterial
			color="#222"
			roughness={0.6}
		/>
	</T.Mesh>

	<Face
		{man}
		index={torso.count - 3}
		radius={torsoRadius}
	/>

	<Skin
		radius={torsoRadius}
		color={props.color}
		count={torso.count}
		spacing={torso.segment}
		positions={torso.display}
		inflation={torso.displayInflation}
	/>
	<Skin
		radius={armRadius}
		color={props.color}
		count={leftArm.count}
		spacing={leftArm.segment}
		positions={leftArm.display}
		inflation={leftArm.displayInflation}
	/>
	<Skin
		radius={armRadius}
		color={props.color}
		count={rightArm.count}
		spacing={rightArm.segment}
		positions={rightArm.display}
		inflation={rightArm.displayInflation}
	/>
</T.Group>
