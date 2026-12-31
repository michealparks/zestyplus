<script lang="ts">
	import { T } from '@threlte/core/webgpu'
	import CameraRig from './CameraRig.svelte'
	import Ground from './Ground.svelte'
	import TubeMan from './TubeMan.svelte'

	const colors = [
		'#e8322a',
		'#f5c518',
		'#1f6fe0',
		'#2fb24c',
		'#f47a1f',
		'#8a3fd1',
		'#ef4f9b',
		'#14b5b0',
	]

	// Rows going back from the camera, each staggered against the one in
	// front so they don't hide each other. Neighbors are at least 6 apart.
	const placements: [number, number][] = [
		[-4.5, 0],
		[4.5, 0],
		[-6.5, -6],
		[0, -6],
		[6.5, -6],
		[-11, -12],
		[-3.5, -12],
		[3.5, -12],
		[11, -12],
		[-7, -18],
	]
	const men = placements.map(([x, z], i) => ({
		position: [x, 0, z] as [number, number, number],
		rotation: (Math.random() - 0.5) * 0.7,
		color: colors[i % colors.length],
		options: { torsoLength: 4.6 + Math.random() * 0.8 },
	}))

	// The camera's occasional tour through the crowd at face level: in
	// between the front pair, through the second row, left along the gap
	// before the third, and back out along the left side. It passes about 2.7
	// or more from every pole: about an arm's length.
	const tour: [number, number, number][] = [
		[-2, 3.9, 2.8],
		[0, 4.1, -2],
		[3.25, 4.2, -6],
		[2, 4.2, -9.3],
		[-1.5, 4.2, -9.2],
		[-5.5, 4.2, -9],
		[-8.7, 4.2, -9.3],
		[-9.8, 4.1, -4.5],
		[-8.3, 3.8, 1.5],
		[-8.2, 3.2, 4.2],
	]
</script>

<T.AmbientLight />
<!-- The shadow box covers the whole crowd, men's full height included. A
     coarse map blurred over a wide radius keeps the shadows soft. -->
<T.DirectionalLight
	position={[10, 10, 10]}
	castShadow
	shadow.camera.left={-24}
	shadow.camera.right={24}
	shadow.camera.top={24}
	shadow.camera.bottom={-24}
	shadow.camera.near={1}
	shadow.camera.far={60}
	shadow.mapSize.width={1024}
	shadow.mapSize.height={1024}
	shadow.radius={6}
	shadow.bias={-0.0005}
	shadow.normalBias={0.03}
/>

<Ground center={[0, -9]} />

<CameraRig
	position={[-6.74, 2.73, 5.2]}
	target={[0, 3.55, -7.95]}
	{tour}
	crowd={placements}
	crowdCenter={[0, 4.2, -9]}
/>

{#each men as man, i (i)}
	<TubeMan {...man} />
{/each}
