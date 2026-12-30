<script lang="ts">
	import {
		Line2NodeMaterial,
		Color,
		MathUtils,
		Mesh,
		Vector3,
		RenderPipeline,
	} from 'three/webgpu'
	import { toonOutlinePass } from 'three/tsl'
	import { Line2 } from 'three/addons/lines/webgpu/Line2.js'
	import { LineGeometry } from 'three/addons/lines/LineGeometry.js'
	import { T, useTask, useThrelte } from '@threlte/core/webgpu'
	import { shiftAndAddVector } from '../../../lib/array'
	import { hueShift } from '#lib/color.js'
	import { useAnalyser } from '#lib'
	import Reflection from '#lib/components/Reflection.svelte'

	const analyser = useAnalyser()
	const { camera, scene, renderer, renderMode, size } = useThrelte()

	const postProcessing = new RenderPipeline(renderer)

	$effect(() => {
		postProcessing.renderer.setSize($size.width, $size.height)
	})

	$effect(() => {
		postProcessing.outputNode = toonOutlinePass(scene, $camera)
	})

	// Render through the toon outline pass instead of the default render.
	$effect(() => {
		renderMode.set('manual')
		return () => renderMode.set('always')
	})

	useTask(() => {
		postProcessing.render()
	})

	let numLines = 60
	/** Opacity of a line with no audio on its band. */
	const minOpacity = 0.6
	/** Half-width of the gap between the two walls of lines at silence. */
	const corridor = 1.5
	/** How quickly a line follows its band upward (per frame). */
	const attack = 0.12
	/** How quickly a line eases back after its band drops (per frame). */
	const release = 0.06
	const smoothed = new Float32Array(numLines)
	let lineLength = 350
	/** Where the camera starts along the corridor. */
	const startZ = 10
	/** How far the camera travels per second. */
	const flySpeed = 8
	/** Spacing between trail points, at about 60 frames a second. */
	const trailStep = flySpeed / 60
	/** Seconds for a line to fade in on arrival. */
	const fadeInDuration = 1.5
	/** Extra delay per line, so they cascade in rather than all at once. */
	const fadeInStagger = 0.015
	let elapsed = 0
	let grid = $state<Mesh>()

	const color = new Color('red')

	const lines: {
		line: Line2
		geometry: LineGeometry
		material: Line2NodeMaterial
		positions: Float32Array
	}[] = []

	for (let i = 0; i < numLines; i += 1) {
		const line = new Line2()
		const geometry = new LineGeometry()
		const material = new Line2NodeMaterial()

		const dir = i % 2 === 0 ? 1 : -1
		const positions = new Float32Array(lineLength * 3)

		// Start each line as a straight trail along its resting wall, running
		// back from where the first live point lands, as if the camera had
		// already been flying. Newest point first, as `shiftAndAddVector`
		// keeps them.
		for (let k = 0; k < lineLength; k += 1) {
			positions[k * 3 + 0] = dir * corridor
			positions[k * 3 + 1] = i / 5
			positions[k * 3 + 2] = startZ - 10 + k * trailStep
		}
		geometry.setPositions(positions)

		// Start invisible; the frame loop fades each line in.
		material.transparent = true
		material.opacity = 0

		lines.push({
			line,
			geometry,
			material,
			positions,
		})
	}

	useTask((delta) => {
		const speed = delta * flySpeed
		const z = (camera.current.position.z -= speed)

		if (grid !== undefined) {
			grid.position.z = z
		}
	})

	useTask((delta) => {
		const { z } = camera.current.position
		const t = performance.now() / 1000
		elapsed += delta

		for (let i = 10, l = lines.length; i < l; i += 1) {
			const line = lines[i]
			const dir = i % 2 === 0 ? 1 : -1

			// Eased attack and slower release, so hits swell out and drift back.
			const raw = analyser.log01[i * 2]
			smoothed[i] = MathUtils.lerp(
				smoothed[i],
				raw,
				raw > smoothed[i] ? attack : release
			)
			const a = smoothed[i]

			// Slow idle wander so the walls never sit perfectly straight.
			const idle = Math.sin(t * 0.3 + i * 0.1) * 0.8 * (1 - a)

			// Resting offset keeps the two sides apart, forming a corridor.
			const x = dir * (corridor + a * 20) + idle

			shiftAndAddVector(line.positions, x, i / 5, z - 10)
			line.geometry.setPositions(line.positions)
			// Never fully fade out, and lift typical music levels (which sit well
			// under 0.3) with a square-root curve so the lines stay readable.
			const level = Math.min(1, a)
			const fadeIn = Math.min(
				1,
				Math.max(0, (elapsed - i * fadeInStagger) / fadeInDuration)
			)
			const targetOpacity =
				(minOpacity + (1 - minOpacity) * Math.sqrt(level)) * fadeIn
			line.material.opacity = MathUtils.lerp(
				line.material.opacity,
				targetOpacity,
				0.1
			)
		}
	})

	// Every minute the camera glides between two views over ten seconds:
	// low, looking down the corridor, and high, looking down on it.
	/** Seconds between switching views. */
	const VIEW_EVERY = 60
	/** Seconds the glide between views takes. */
	const VIEW_GLIDE = 10

	const views = {
		forward: { height: 4, targetHeight: 4, targetAhead: 10 },
		top: { height: 15, targetHeight: 2, targetAhead: 8 },
	}

	/** 0 = forward view, 1 = top view; eased between when switching. */
	let viewProgress = 0
	let viewGoal = 0
	let viewTime = 0
	let nextViewSwitch = VIEW_EVERY

	const easeInOutCubic = (t: number) =>
		t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2

	const target = new Vector3()

	useTask((delta) => {
		viewTime += delta
		if (viewTime >= nextViewSwitch) {
			viewGoal = 1 - viewGoal
			nextViewSwitch = viewTime + VIEW_EVERY
		}
		const step = delta / VIEW_GLIDE
		viewProgress =
			viewGoal > viewProgress
				? Math.min(viewGoal, viewProgress + step)
				: Math.max(viewGoal, viewProgress - step)
		const blend = easeInOutCubic(viewProgress)

		const { forward, top } = views
		const { z } = camera.current.position
		camera.current.position.set(
			0,
			MathUtils.lerp(forward.height, top.height, blend),
			z
		)
		target.set(
			0,
			MathUtils.lerp(forward.targetHeight, top.targetHeight, blend),
			z - MathUtils.lerp(forward.targetAhead, top.targetAhead, blend)
		)
		camera.current.lookAt(target)
	})
</script>

<T.PerspectiveCamera
	makeDefault
	fov={100}
	position={[0, 4, startZ]}
	oncreate={(ref) => ref.lookAt(0, 2, 0)}
></T.PerspectiveCamera>

{#each lines as { line, material, geometry }, index (line.uuid)}
	<T is={line}>
		<T
			is={material}
			linewidth={2}
			color={hueShift(color, index / 2000)}
		/>
		<T is={geometry} />
	</T>
{/each}

<Reflection />
