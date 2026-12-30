<script lang="ts">
	import { T } from '@threlte/core/webgpu'
	import { OrbitControls } from '@threlte/extras/webgpu'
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
</script>

<T.AmbientLight />
<T.DirectionalLight position={[10, 10, 10]} />

<T.PerspectiveCamera
	makeDefault
	position={[-6.74, 2.73, 5.2]}
>
	<OrbitControls target={[0, 3.55, -7.95]} />
</T.PerspectiveCamera>

{#each men as man, i (i)}
	<TubeMan {...man} />
{/each}
