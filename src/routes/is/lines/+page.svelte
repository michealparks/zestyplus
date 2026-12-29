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
	import { hueShift } from '$lib/color'
	import { useAnalyser } from '$lib'
	import { fade } from '$lib/transitions'
	import Reflection from '$lib/components/Reflection.svelte'

	const analyser = useAnalyser()
	const { camera, scene, renderer, renderMode, size } =
		useThrelte()

	const postProcessing = new RenderPipeline(renderer)

	$effect(() => {
		postProcessing.renderer.setSize($size.width, $size.height)
	})

	$effect(() => {
		postProcessing.outputNode = toonOutlinePass(scene, $camera)
	})



	let numLines = 60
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

		for (let i = 10, l = lines.length; i < l; i += 1) {
			const line = lines[i]
			const dir = i % 2 === 0 ? 1 : -1

			const x = Math.sin(performance.now() / 300 + i) * 10 * dir

			shiftAndAddVector(line.positions, x, i / 5, z - 10)
			line.geometry.setPositions(line.positions)
			line.material.opacity = 1
		}
	})

	let dbgT = 0
	useTask((delta) => {
		dbgT += delta
		if (dbgT > 1) {
			dbgT = 0
			const c = camera.current
			const l = lines[12]; console.warn('DBG2', l.material.color.getHexString(), l.material.opacity, l.material.transparent, l.material.linewidth, l.geometry.instanceCount, l.geometry.boundingSphere?.center.toArray().map((n) => n.toFixed(1)).join(','), l.geometry.boundingSphere?.radius.toFixed(1), l.positions.slice(0, 6).join(','), l.line.frustumCulled); console.warn('DBG', c.type, c.uuid.slice(0, 4), c.position.toArray().map((n) => n.toFixed(1)).join(','), 'children', scene.children.length, 'line0', lines[12].line.parent?.type, lines[12].line.material?.type, lines[12].line.geometry?.type, lines[12].line.visible, renderMode.current)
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
			linewidth={1.5}
			color={hueShift(color, index / 2000)}
			transition={fade}
		/>
		<T is={geometry} />
	</T>
{/each}

<Reflection />
