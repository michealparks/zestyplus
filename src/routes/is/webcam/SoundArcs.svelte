<script lang="ts">
	import { T, useTask } from '@threlte/core/webgpu'
	import {
		AdditiveBlending,
		BufferAttribute,
		BufferGeometry,
		Color,
		DoubleSide,
		DynamicDrawUsage,
		MathUtils,
	} from 'three'
	import { useAnalyser } from '#lib'
	import { theme } from './theme'

	interface Props {
		/** Frequencies drawn along each arc, from its middle to its ends. */
		range: [lowHz: number, highHz: number]
		/** The drum whose hits send out an arc. */
		drum: 'kick' | 'snare'
	}

	let { range, drum }: Props = $props()

	const analyser = useAnalyser()

	const arcCount = 6
	const segments = 64
	const halfAngle = MathUtils.DEG2RAD * 38
	const startRadius = 0.9
	const endRadius = 3.6
	const lifetime = 1.6
	/** Shortest time between arcs, so fast drums don't become a stream. */
	const minGap = 0.45
	const lineWidth = 0.05
	const waveHeight = 0.7

	const { r, g, b } = new Color(theme.accent)

	const pointCount = segments + 1

	const arcs = Array.from({ length: arcCount }, () => ({
		/** Spectrum along the arc at the moment it was sent out. */
		levels: new Float32Array(pointCount),
		age: Infinity,
		strength: 0,
	}))

	// All arcs share one mesh: each is a ribbon with two vertices per point.
	// Blending is additive, so a black arc is an invisible one.
	const vertexCount = arcCount * pointCount * 2
	const positions = new BufferAttribute(new Float32Array(vertexCount * 3), 3)
	const colors = new BufferAttribute(new Float32Array(vertexCount * 3), 3)
	positions.setUsage(DynamicDrawUsage)
	colors.setUsage(DynamicDrawUsage)

	const indices: number[] = []
	for (let a = 0; a < arcCount; a += 1) {
		for (let i = 0; i < segments; i += 1) {
			const v = (a * pointCount + i) * 2
			indices.push(v, v + 1, v + 2, v + 2, v + 1, v + 3)
		}
	}

	const geometry = new BufferGeometry()
	geometry.setAttribute('position', positions)
	geometry.setAttribute('color', colors)
	geometry.setIndex(indices)

	const emit = (strength: number) => {
		const arc = arcs.find(({ age }) => age >= lifetime)
		if (!arc) return

		const [low, high] = range

		for (let i = 0; i < pointCount; i += 1) {
			const t = (i / segments) * 2 - 1
			const hz = low * Math.pow(high / low, Math.abs(t))
			// Taper so the ends of the arc come to rest
			arc.levels[i] = analyser.sampleHz(hz) * (1 - t * t)
		}

		arc.strength = strength
		arc.age = 0
	}

	const draw = () => {
		arcs.forEach((arc, a) => {
			const t = Math.min(1, arc.age / lifetime)
			const radius = MathUtils.lerp(startRadius, endRadius, t)
			const height = waveHeight * (1 - t * 0.5)
			const fade = arc.strength * (1 - t)

			for (let i = 0; i < pointCount; i += 1) {
				const along = (i / segments) * 2 - 1
				const angle = along * halfAngle
				const x = Math.sin(angle)
				const z = Math.cos(angle)
				const y = arc.levels[i] * height
				// Lean the ribbon back to face the camera, above and in front
				const inner = radius - lineWidth * 0.7
				const v = (a * pointCount + i) * 2

				positions.setXYZ(v, x * radius, y, z * radius)
				positions.setXYZ(v + 1, x * inner, y + lineWidth * 0.7, z * inner)

				const light = fade * (1 - along ** 4)
				colors.setXYZ(v, r * light, g * light, b * light)
				colors.setXYZ(v + 1, r * light, g * light, b * light)
			}
		})

		positions.needsUpdate = true
		colors.needsUpdate = true
	}

	let sinceLast = Infinity

	useTask((delta) => {
		sinceLast += delta
		for (const arc of arcs) arc.age += delta

		const hit = drum === 'kick' ? analyser.kickOnset : analyser.snareOnset
		if (hit && sinceLast >= minGap) {
			sinceLast = 0
			// The envelope jumps to 0.6..1 on a hit, by how hard it was
			emit(analyser[drum] * 1.5)
		}

		draw()
	})
</script>

<!-- The vertices move every frame, so skip culling by stale bounds. -->
<T.Mesh frustumCulled={false}>
	<T is={geometry} />
	<T.MeshBasicMaterial
		vertexColors
		transparent
		blending={AdditiveBlending}
		depthWrite={false}
		side={DoubleSide}
	/>
</T.Mesh>
