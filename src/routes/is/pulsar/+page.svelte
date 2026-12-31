<script lang="ts">
	import { disposeOnUnmount } from '#lib/hooks/disposeOnUnmount.svelte.js'
	import { useAnalyser } from '#lib'
	import { T, useTask, useThrelte } from '@threlte/core/webgpu'
	import { Line2 } from 'three/addons/lines/webgpu/Line2.js'
	import { LineGeometry } from 'three/addons/lines/LineGeometry.js'
	import {
		BufferAttribute,
		BufferGeometry,
		DoubleSide,
		Group,
		Line2NodeMaterial,
		Mesh,
		MeshBasicNodeMaterial,
	} from 'three/webgpu'

	// Stacked pulse plots in the style of the classic pulsar chart: flat
	// lines that erupt into jagged peaks near the middle, each line hiding
	// the ones behind it. New lines enter at the bottom and drift upwards.

	const analyser = useAnalyser()
	const { size } = useThrelte()

	/** Number of stacked lines. */
	const count = 38
	/** Vertices per line. */
	const vertices = 200
	/** Half the width of a line, in world units. */
	const halfWidth = 1
	/** Half the width of the region where peaks can rise. */
	const activeHalfWidth = 0.55
	/** Vertical gap between lines. */
	const spacing = 0.045
	/** Tallest peak, in world units. */
	const peakHeight = 0.55
	/** Seconds between new lines. */
	const interval = 0.11
	/** Line thickness in pixels. */
	const lineWidth = 1.6
	/** Rows over which lines fade in at the bottom and out at the top. */
	const fadeRows = 3

	const minHz = 40
	const maxHz = 9000

	const fov = 30
	const contentWidth = halfWidth * 2 + 0.3
	const contentHeight = count * spacing + peakHeight + 0.3

	// Fit the whole plot on screen at any aspect ratio.
	const distance = $derived.by(() => {
		const tanHalf = Math.tan(((fov / 2) * Math.PI) / 180)
		const aspect = $size.width / Math.max(1, $size.height)
		return Math.max(
			contentHeight / 2 / tanHalf,
			contentWidth / 2 / (tanHalf * aspect)
		)
	})

	// ---- Noise ----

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

	const fbm = (x: number) =>
		valueNoise(x) * 0.6 +
		valueNoise(x * 2.3 + 17) * 0.3 +
		valueNoise(x * 5.1 + 41) * 0.1

	// ---- Rows ----

	interface Row {
		group: Group
		line: Line2
		material: Line2NodeMaterial
		fill: Mesh
		fillPositions: BufferAttribute
	}

	const linePoints = new Float32Array(vertices * 3)
	const fillMaterial = new MeshBasicNodeMaterial({
		color: 'black',
		side: DoubleSide,
		depthTest: false,
		depthWrite: false,
	})

	// Two triangles between each pair of neighbouring vertices.
	const fillIndex: number[] = []
	for (let i = 0; i < vertices - 1; i += 1) {
		const top = i * 2
		fillIndex.push(top, top + 1, top + 2, top + 1, top + 3, top + 2)
	}

	const rows: Row[] = []

	for (let i = 0; i < count; i += 1) {
		const material = new Line2NodeMaterial({
			color: 'white',
			linewidth: lineWidth,
			depthTest: false,
			depthWrite: false,
		})
		const line = new Line2(new LineGeometry(), material)

		const fillGeometry = new BufferGeometry()
		const fillPositions = new BufferAttribute(
			new Float32Array(vertices * 2 * 3),
			3
		)
		fillGeometry.setAttribute('position', fillPositions)
		fillGeometry.setIndex(fillIndex)
		const fill = new Mesh(fillGeometry, fillMaterial)

		// Occlusion comes from draw order rather than depth, so the lines
		// keep their exact positions: each row paints its black fill over
		// the rows behind it, then its own line on top.
		line.frustumCulled = false
		fill.frustumCulled = false

		const group = new Group()
		group.add(fill, line)
		group.visible = false

		rows.push({ group, line, material, fill, fillPositions })
	}

	// Each row's line and fill are built in code, out of Threlte's reach.
	disposeOnUnmount(...rows.map((row) => row.group))

	/** Mirrors the spectrum around the centre so bass pumps the middle. */
	const frequencyAt = (x: number, side: number) => {
		const u = Math.min(1, Math.abs(x) / activeHalfWidth)
		// Slightly different frequencies each side so the halves differ.
		const hz = minHz * Math.pow(maxHz / minHz, u) * (side < 0 ? 1 : 1.15)
		return hz
	}

	/**
	 * Broad, flat-topped envelope: near 1 across the middle, easing to 0 at
	 * the edge of the active region.
	 */
	const envelope = (x: number) => {
		const t = Math.min(1, Math.max(0, 1 - Math.abs(x) / activeHalfWidth) / 0.65)
		return t * t * (3 - 2 * t)
	}

	let rowSeed = 0

	/**
	 * A made-up pulse profile for the rows that fill the screen on load: a
	 * handful of narrow spikes clustered near the middle, varying per row,
	 * so the page opens on a full stack like the album cover.
	 */
	const coverLevel = (x: number, seed: number) => {
		let level = 0
		const bumps = 3 + Math.floor(hash(seed * 1.7) * 3)
		for (let b = 0; b < bumps; b += 1) {
			const k = seed * 5.3 + b * 11.1
			const centre = (hash(k) - 0.5) * 0.55
			const width = 0.025 + hash(k + 1) * 0.06
			const height = 0.15 + hash(k + 2) * 0.3
			const d = (x - centre) / width
			level += height * Math.exp(-d * d)
		}
		return Math.min(0.5, level)
	}

	const writeRow = (row: Row, cover = false) => {
		rowSeed += 1
		const seed = rowSeed * 0.37
		const positions = row.fillPositions.array as Float32Array
		const energy = analyser.energyCurve

		for (let i = 0; i < vertices; i += 1) {
			const x = (i / (vertices - 1)) * 2 * halfWidth - halfWidth
			const env = envelope(x)

			// Jagged, row-to-row varying structure so peaks look organic
			// rather than a straight plot of the spectrum.
			const n = fbm(x * 9 + seed * 3.1 + (x < 0 ? 0 : 100))
			const level =
				env <= 0
					? 0
					: cover
						? coverLevel(x, rowSeed)
						: analyser.sampleHz(frequencyAt(x, x), false)

			// A little idle texture so silence still looks like the cover.
			const idle = env * (0.06 + 0.12 * n)
			const audio = env * Math.pow(level, 1.4) * (0.45 + 0.9 * n)
			// Fine jitter along the whole line, stronger near the middle.
			const jitter =
				(hash(i * 13.37 + rowSeed * 7.1) - 0.5) *
				(0.012 + 0.05 * env) *
				(0.5 + (cover ? 0.5 : energy))

			const y = (idle + audio) * peakHeight + jitter * peakHeight

			const p = i * 3
			linePoints[p + 0] = x
			linePoints[p + 1] = y
			linePoints[p + 2] = 0

			const f = i * 6
			positions[f + 0] = x
			positions[f + 1] = y
			positions[f + 2] = 0
			positions[f + 3] = x
			positions[f + 4] = -spacing
			positions[f + 5] = 0
		}

		row.line.geometry.setPositions(linePoints)
		row.fillPositions.needsUpdate = true
		row.fill.geometry.computeBoundingSphere()
		row.group.visible = true
	}

	/** Rows from newest (front, bottom) to oldest (back, top). */
	const order = [...rows]
	let elapsed = 0

	// Open on a full stack, oldest (top) first, so live rows push in from
	// the bottom and gradually replace it.
	for (let age = count - 1; age >= 0; age -= 1) {
		writeRow(order[age], true)
	}

	// Centre the stack, allowing for the peaks that usually rise above the
	// top row so the plot looks centred while music plays.
	const bottom = -((count - 1) * spacing + peakHeight * 0.3) / 2

	useTask((delta) => {
		elapsed += delta

		while (elapsed >= interval) {
			elapsed -= interval
			// Recycle the oldest row as the newest.
			const oldest = order.pop()
			if (!oldest) break
			writeRow(oldest)
			order.unshift(oldest)
		}

		const phase = elapsed / interval

		for (let age = 0; age < count; age += 1) {
			const row = order[age]
			const slot = age + phase

			row.group.position.y = bottom + slot * spacing

			// Front rows draw last so they hide the rows behind them.
			const renderOrder = (count - age) * 2
			row.fill.renderOrder = renderOrder
			row.line.renderOrder = renderOrder + 1

			const fadeIn = Math.min(1, slot / fadeRows)
			const fadeOut = Math.min(1, (count - 1 - slot) / fadeRows)
			const brightness = Math.max(0, Math.min(fadeIn, fadeOut))
			row.material.color.setScalar(brightness)
		}
	})
</script>

<T.PerspectiveCamera
	makeDefault
	{fov}
	position.z={distance}
/>

{#each rows as row (row.group.uuid)}
	<T is={row.group} />
{/each}
