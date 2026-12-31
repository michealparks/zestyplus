<script
	lang="ts"
	module
>
	import { Vector3, type Mesh } from 'three'

	const position = new Vector3()
</script>

<script lang="ts">
	import { untrack } from 'svelte'
	import { T, useTask, useThrelte, type Props } from '@threlte/core/webgpu'
	import { CpuMarchingCubes } from './CpuMarchingCubes'
	import {
		GpuMarchingCubes,
		supportsGpuMarchingCubes,
	} from './GpuMarchingCubes'
	import { MarchingCube } from './MarchingCube'
	import { MarchingPlane } from './MarchingPlane'

	type MarchingCubesProps = {
		/** Grid points per side; fixed when the component is created. */
		resolution?: number
		maxTriangles?: number
		isolation?: number
		/** How far each ball's pull reaches; see GpuMarchingCubes.softness. */
		softness?: number
	} & Omit<Props<Mesh>, 'softness'>

	let {
		resolution = 96,
		maxTriangles,
		isolation = 80,
		softness = 0,
		children,
		ref = $bindable(),
		...props
	}: MarchingCubesProps = $props()

	const { renderer } = useThrelte()

	const Implementation = supportsGpuMarchingCubes(renderer)
		? GpuMarchingCubes
		: CpuMarchingCubes
	const marchingCubes = new Implementation(undefined, {
		resolution: untrack(() => resolution),
		maxTriangles: untrack(() => maxTriangles),
	})
	marchingCubes.scale.setScalar(2)

	$effect(() => {
		marchingCubes.setShape(isolation, softness)
	})

	useTask(() => {
		marchingCubes.reset()

		let hasPlane = false

		for (const child of marchingCubes.children) {
			if (child instanceof MarchingCube) {
				child.getWorldPosition(position)

				// same mapping as before: world -1..1 → grid 0..1
				position.addScalar(1).multiplyScalar(0.5)

				marchingCubes.addBall(
					position.x,
					position.y,
					position.z,
					child.strength,
					child.subtract,
					child.color
				)
			} else if (child instanceof MarchingPlane && !hasPlane) {
				marchingCubes.setPlane(
					child.axis,
					child.strength,
					child.subtract,
					child.color
				)
				hasPlane = true
			}
		}

		if (!hasPlane) marchingCubes.setPlane('y', 0, 1)

		marchingCubes.update(renderer)
	})
</script>

<T
	is={marchingCubes}
	bind:ref
	{...props}
>
	{@render children?.({ ref: marchingCubes })}
</T>
