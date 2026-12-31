<script lang="ts">
	import { onDestroy } from 'svelte'
	import { T, useTask } from '@threlte/core/webgpu'
	import {
		CanvasTexture,
		DoubleSide,
		DynamicDrawUsage,
		InstancedBufferAttribute,
		InstancedMesh,
		MathUtils,
		Matrix4,
		MeshStandardNodeMaterial,
		PlaneGeometry,
		SRGBColorSpace,
		Vector3,
	} from 'three/webgpu'
	import { attribute, floor, mod, texture, uv, vec2 } from 'three/tsl'
	import { emojis } from '#lib/emojis.js'
	import { createPiece, throwPiece, updatePiece } from './confetti'
	import { createSurface } from './heights'

	interface Props {
		/** The TVs, for the emojis to land on. */
		heap: InstancedMesh
		floorY: number
		/** Emojis fall while true, and are swept away once it's false. */
		falling: boolean
	}

	let { heap, floorY, falling }: Props = $props()

	// ---- Tuning ----
	/** The most emojis at once; the oldest make way for new ones. */
	const maxPieces = 500
	/** Thrown all at once at midnight, then this many a second. */
	const burst = 160
	const perSecond = 5
	const size: [number, number] = [1.6, 2.6]

	const surface = $derived(createSurface(heap, floorY))

	// ---- One sheet with every emoji ----
	const columns = 6
	const rows = Math.ceil(emojis.length / columns)
	const cell = 128

	const createSheet = () => {
		const canvas = document.createElement('canvas')
		canvas.width = columns * cell
		canvas.height = rows * cell
		const context = canvas.getContext('2d')
		if (context) {
			context.font = `${cell * 0.74}px sans-serif`
			context.textAlign = 'center'
			context.textBaseline = 'middle'
			emojis.forEach((emoji, i) => {
				context.fillText(
					emoji,
					((i % columns) + 0.5) * cell,
					(Math.floor(i / columns) + 0.54) * cell
				)
			})
		}
		const sheet = new CanvasTexture(canvas)
		sheet.colorSpace = SRGBColorSpace
		sheet.anisotropy = 8
		return sheet
	}

	const sheet = createSheet()
	const geometry = new PlaneGeometry(1, 1)
	const kinds = new InstancedBufferAttribute(new Float32Array(maxPieces), 1)
	geometry.setAttribute('kind', kinds)

	const kind = attribute<'float'>('kind', 'float')
	const corner = vec2(mod(kind, columns), floor(kind.div(columns)))
	const at = corner
		.add(vec2(uv().x, uv().y.oneMinus()))
		.div(vec2(columns, rows))
	const picture = texture(sheet, vec2(at.x, at.y.oneMinus()))

	const material = new MeshStandardNodeMaterial()
	material.colorNode = picture
	// Some light of their own, so they read against the dark room
	material.emissiveNode = picture.rgb.mul(0.35)
	material.roughness = 0.7
	material.alphaTest = 0.5
	material.side = DoubleSide

	const mesh = new InstancedMesh(geometry, material, maxPieces)
	mesh.instanceMatrix.setUsage(DynamicDrawUsage)
	mesh.frustumCulled = false
	mesh.count = 0

	// ---- Motion ----
	// Each lies a hair above the last, so overlapping ones don't flicker
	const pieces = Array.from({ length: maxPieces }, (_, i) =>
		createPiece(0.03 + (i / maxPieces) * 0.08)
	)
	let next = 0

	const drop = (height: number) => {
		const i = next
		next = (next + 1) % maxPieces
		mesh.count = Math.max(mesh.count, i + 1)

		throwPiece(
			pieces[i],
			MathUtils.randFloatSpread(54),
			height,
			MathUtils.randFloat(-7, 15),
			MathUtils.randFloat(size[0], size[1])
		)
		kinds.setX(i, Math.floor(Math.random() * emojis.length))
		kinds.needsUpdate = true
	}

	const scale = new Vector3()
	const matrix = new Matrix4()

	let owed = 0
	let started = false
	/** 1 while the party lasts, shrinking to 0 as it's swept away. */
	let presence = 0

	useTask((delta) => {
		if (falling) {
			if (!started) {
				started = true
				next = 0
				mesh.count = 0
				for (let i = 0; i < burst; i += 1) drop(MathUtils.randFloat(18, 48))
			}
			presence = 1
			owed += delta * perSecond
			for (; owed >= 1; owed -= 1) drop(MathUtils.randFloat(24, 30))
		} else {
			started = false
			owed = 0
			presence = Math.max(0, presence - delta / 1.5)
			if (presence === 0) {
				mesh.count = 0
				return
			}
		}

		let moved = false

		for (let i = 0; i < mesh.count; i += 1) {
			const piece = pieces[i]
			if (piece.asleep && presence === 1) continue
			moved = true
			updatePiece(piece, surface, delta)
			mesh.setMatrixAt(
				i,
				matrix.compose(
					piece.position,
					piece.rotation,
					scale.setScalar(piece.size * presence)
				)
			)
		}
		if (moved) mesh.instanceMatrix.needsUpdate = true
	})

	onDestroy(() => {
		sheet.dispose()
		geometry.dispose()
		material.dispose()
		mesh.dispose()
	})
</script>

<T
	is={mesh}
	dispose={false}
/>
