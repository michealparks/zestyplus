<script lang="ts">
	import { DoubleSide, NeutralToneMapping } from 'three'
	import { T, useThrelte } from '@threlte/core/webgpu'
	// The WebGPU VirtualEnvironment is still a stub in @threlte/extras/webgpu,
	// but the main-entry one works with WebGPURenderer.
	import { VirtualEnvironment } from '@threlte/extras'
	import { provideWebcamTexture } from '#lib/hooks/useWebcamTexture.svelte.js'
	import { createWebcamMotionMaterial } from '#lib/hooks/webcamMotion.svelte.js'

	// Soft blobs of the webcam, wherever there is movement.

	const { toneMapping, size } = useThrelte()

	// The default AgX tone mapping pulls the blobs' colours toward grey.
	$effect(() => {
		const previous = toneMapping.current
		toneMapping.set(NeutralToneMapping)
		return () => toneMapping.set(previous)
	})

	const webcam = provideWebcamTexture()
	const material = createWebcamMotionMaterial(webcam.texture, {
		style: 'blobs',
		// Smaller blocks, so the blobs trace the movement's shape.
		pixelSize: 12,
		// Ease colours and let motion linger a little, so the blobs swell and
		// fade rather than flicker, without smearing the movement.
		smoothing: 0.3,
		persistence: 0.94,
		audio: true,
		// Colour the blobs as a few flat tones of the image's big shapes.
		shapes: 5,
		// A new palette every 10 seconds, each blending in over 10 seconds.
		palettes: [
			// Dusk: indigo, slate blue, dusty rose, sand
			['#1e2442', '#3f5e78', '#b9776c', '#e6c29c'],
			// Lagoon: deep teal, sea green, seafoam, pale sand
			['#0f2a33', '#1f6f78', '#5fb3a1', '#e8e2b8'],
			// Ember: oxblood, crimson, burnt orange, apricot
			['#2a1018', '#7a2638', '#d0633c', '#f4c27a'],
			// Orchid: aubergine, plum, orchid, blush
			['#22163a', '#5b3a7a', '#c06fa4', '#f2c6d6'],
			// Moss: forest, olive, chartreuse, cream
			['#1b2418', '#4a5e32', '#a3a653', '#ece3b0'],
			// Glacier: navy, steel blue, ice blue, frost
			['#14213d', '#3a6ea5', '#8fbcd4', '#eef4f2'],
		],
		paletteSeconds: 10,
		// Switch at random between blobs, smoke, dots, kaleidoscope, ripples and
		// contours.
		modes: true,
	})

	const cameraZ = 16
	const fov = 50
	/** 4:3, like the video. */
	const videoAspect = 4 / 3
	const viewHeight = 2 * cameraZ * Math.tan(((fov / 2) * Math.PI) / 180)

	/**
	 * Just big enough to fill the view, so the whole frame shows and only the
	 * window's shape crops it.
	 */
	const planeSize = $derived.by((): [number, number] => {
		const viewWidth = viewHeight * ($size.width / Math.max(1, $size.height))
		const height = Math.max(viewHeight, viewWidth / videoAspect)
		return [height * videoAspect, height]
	})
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

<!-- Soft, slightly warm light from in front, which sets the blobs' brightness. -->
<VirtualEnvironment frames={1}>
	{@render softbox([-8, 10, 10], [12, 8], [2.4, 2.2, 1.9])}
	{@render softbox([10, 2, 6], [4, 10], [1.1, 1.2, 1.4])}
	{@render softbox([0, -10, 0], [20, 20], [0.25, 0.2, 0.18])}
</VirtualEnvironment>

<T.HemisphereLight args={['#dfe8ff', '#5a4030', 0.6]} />

<T.DirectionalLight
	position={[-6, 10, 8]}
	color="#fff1de"
	intensity={2.5}
/>

<T.DirectionalLight
	position={[8, 2, 6]}
	color="#cfe0ff"
	intensity={0.8}
/>

<T.PerspectiveCamera
	makeDefault
	{fov}
	position.z={cameraZ}
/>

<T.Mesh>
	<T.PlaneGeometry args={planeSize} />
	<T
		is={material}
		color="#111"
	/>
</T.Mesh>
