<script lang="ts">
	import {
		usePostProcessing,
		usePostProcessingOptions,
	} from '#lib/hooks/postprocessing.svelte.js'
	import {
		Line2NodeMaterial,
		Color,
		MathUtils,
		Mesh,
		Vector3,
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
	const { camera } = useThrelte()

	// Render through the toon outline pass instead of the default render.
	usePostProcessing(({ scene, camera }) => {
		const outline = toonOutlinePass(scene, camera)
		return { output: outline, dispose: [outline] }
	})
	// Flat toon shading reads better clean.
	usePostProcessingOptions({ grain: 0 })

	let numLines = 60
	/** Opacity of a line with no audio on its band. */
	const minOpacity = 0.8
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
	/** First line the frame loop drives; the ones below stay hidden. */
	const firstLine = 10
	let grid = $state<Mesh>()

	const color = new Color('red')
	/** Lifts the unlit lines above 1 so AgX tone mapping leaves them bright. */
	const intensity = 2.2

	// ---- Made-up history, so the page opens mid-song ----

	const hash = (n: number) => {
		const s = Math.sin(n * 127.1 + 311.7) * 43758.5453
		return s - Math.floor(s)
	}

	const valueNoise = (x: number) => {
		const i = Math.floor(x)
		const f = x - i
		const u = f * f * (3 - 2 * f)
		return hash(i) * (1 - u) + hash(i + 1) * u
	}

	/**
	 * A stand-in for `analyser.log01` at `time` seconds: a 120 bpm kick
	 * that dominates the low lines, noisier texture on the high ones, and
	 * slow swells so the walls bulge in sections.
	 */
	const fakeLevel = (i: number, time: number) => {
		const low = 1 - (i - firstLine) / (numLines - firstLine)
		const beat = (time * 2) % 1
		const kick = Math.exp(-beat * 7)
		const texture = valueNoise(time * 6 + i * 3.7)
		const swell = 0.5 + 0.5 * Math.sin(time * 0.35 + i * 0.12)
		return (kick * low + texture * (1 - low) * 0.7) * swell * 0.2
	}

	const idleAt = (i: number, time: number, a: number) =>
		Math.sin(time * 0.3 + i * 0.1) * 0.8 * (1 - a)

	const startTime = performance.now() / 1000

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

		// Fill each trail with made-up history running back from where the
		// first live point lands, as if the camera had already been flying
		// through a song. Played oldest to newest through the same smoothing
		// as the live loop, so the first live frame carries on seamlessly.
		// Newest point first, as `shiftAndAddVector` keeps them.
		let a = 0
		for (let k = lineLength - 1; k >= 0; k -= 1) {
			const time = startTime - k / 60
			const raw = fakeLevel(i, time)
			a = MathUtils.lerp(a, raw, raw > a ? attack : release)
			const x = dir * (corridor + a * 20) + idleAt(i, time, a)
			positions[k * 3 + 0] = x
			positions[k * 3 + 1] = i / 5
			positions[k * 3 + 2] = startZ - 10 + k * trailStep
		}
		smoothed[i] = a
		geometry.setPositions(positions)

		material.transparent = true
		// Lines below `firstLine` are never driven, so keep them hidden.
		material.opacity =
			i < firstLine
				? 0
				: minOpacity + (1 - minOpacity) * Math.sqrt(Math.min(1, a))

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

	useTask(() => {
		const { z } = camera.current.position
		const t = performance.now() / 1000

		for (let i = firstLine, l = lines.length; i < l; i += 1) {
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
			const idle = idleAt(i, t, a)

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
			color={hueShift(color, index / 2000)
				.clone()
				.multiplyScalar(intensity)}
		/>
		<T is={geometry} />
	</T>
{/each}

<Reflection />
