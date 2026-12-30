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
	import { fade } from '#lib/transitions.js'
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

		for (let j = 0, l = lineLength * 3; j < l; j += 3) {
			positions[j + 0] = dir * 10
			positions[j + 1] = i / 5
		}
		geometry.setPositions(positions)

		lines.push({
			line,
			geometry,
			material,
			positions,
		})
	}

	useTask((delta) => {
		const speed = delta * 8
		const z = (camera.current.position.z -= speed)

		if (grid !== undefined) {
			grid.position.z = z
		}
	})

	useTask(() => {
		const { z } = camera.current.position
		const t = performance.now() / 1000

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
			const targetOpacity = minOpacity + (1 - minOpacity) * Math.sqrt(level)
			line.material.opacity = MathUtils.lerp(
				line.material.opacity,
				targetOpacity,
				0.1
			)
		}
	})

	let view = $state('forward')

	const target = new Vector3()
	const vec3 = new Vector3()

	useTask((delta) => {
		const { z } = camera.current.position

		if (view === 'forward') {
			camera.current.position.lerp(vec3.set(0, 4, z), delta)
			target.lerp(vec3.set(0, 4, z - 10), delta)
		} else {
			camera.current.position.lerp(vec3.set(0, 15, z), delta)
			target.lerp(vec3.set(0, 2, z - 8), delta)
		}

		camera.current.lookAt(target)
	})

	$effect(() => {
		const id = setInterval(() => {
			view = view === 'forward' ? 'top' : 'forward'
		}, 60_000)
		return () => clearInterval(id)
	})
</script>

<T.PerspectiveCamera
	makeDefault
	fov={100}
	position={[0, 4, 10]}
	oncreate={(ref) => ref.lookAt(0, 2, 0)}
></T.PerspectiveCamera>

{#each lines as { line, material, geometry }, index (line.uuid)}
	<T is={line}>
		<T
			is={material}
			linewidth={2}
			color={hueShift(color, index / 2000)}
			transition={fade}
		/>
		<T is={geometry} />
	</T>
{/each}

<Reflection />
