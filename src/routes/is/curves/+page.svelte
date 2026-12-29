<script lang="ts">
	import { onDestroy } from 'svelte'
	import { Color, MathUtils, Line2NodeMaterial } from 'three/webgpu'
	import {
		float,
		instanceIndex,
		mix,
		uniform,
		varying,
		vec3,
		vec4,
	} from 'three/tsl'
	import { Line2 } from 'three/addons/lines/webgpu/Line2.js'
	import { LineGeometry } from 'three/addons/lines/LineGeometry.js'
	import type { InterleavedBufferAttribute } from 'three'

	import { T, useTask, useThrelte } from '@threlte/core/webgpu'
	import { useAnalyser } from '#lib'

	const { camera } = useThrelte()
	const analyser = useAnalyser()

	const iterations = 200

	// --- Shape: a harmonic curve whose phases drift, so it keeps morphing ---

	const loops = MathUtils.randInt(2, 3)
	const radius = MathUtils.randFloat(5, 6)
	const amplitude = MathUtils.randFloat(2, 10)
	const frequencyX = MathUtils.randFloat(2, 3)
	const frequencyY = MathUtils.randFloat(2, 3)
	const twist = MathUtils.randFloat(0.5, 2)

	const numPoints = 2000
	const segments = numPoints - 1

	/** Phase offsets that drift over time. Each moves at its own rate. */
	const phase = { x: 0, y: 0, z: 0, a: 0 }
	const phaseRates = { x: 0.31, y: 0.23, z: 0.17, a: 0.13 }

	/** Morph speed with no music, and how much louder music speeds it up. */
	const baseMorphSpeed = 0.15
	const energyMorphSpeed = 0.6
	/** How quickly the morph speed follows the music (per second). */
	const morphEase = 1
	let morphSpeed = baseMorphSpeed

	/** Writes the curve's point at u (0-1 along its length) into out[offset..]. */
	const shapeAt = (u: number, out: Float32Array | number[], offset: number) => {
		const t = u * Math.PI * 2 * loops
		const r = amplitude * (1 + 0.15 * Math.sin(phase.a * 0.7))
		out[offset] =
			Math.sin(t * frequencyX + phase.x) * (radius + r * Math.sin(t + phase.a))
		out[offset + 1] =
			Math.cos(t * frequencyY + phase.y) * (radius + r * Math.cos(t + phase.a))
		out[offset + 2] = r * Math.sin(t * twist + phase.z)
	}

	// --- Geometry ring buffer ---
	// Each frame the current shape is written into one geometry. Curve i shows
	// the shape from i frames ago, so while the shape morphs the curves fan out
	// into a ribbon, and when it's still they draw together.

	const initial = new Float32Array(numPoints * 3)
	for (let i = 0; i < numPoints; i += 1) shapeAt(i / segments, initial, i * 3)

	const geometries = Array.from({ length: iterations }, () =>
		new LineGeometry().setPositions(initial)
	)
	let ringHead = 0

	const point = new Float32Array(3)

	const writeShape = (geometry: LineGeometry) => {
		const attribute = geometry.attributes
			.instanceStart as InterleavedBufferAttribute
		// Interleaved as [startX, startY, startZ, endX, endY, endZ] per segment.
		const data = attribute.data.array as Float32Array
		for (let i = 0; i < numPoints; i += 1) {
			shapeAt(i / segments, point, 0)
			if (i < segments) data.set(point, i * 6)
			if (i > 0) data.set(point, (i - 1) * 6 + 3)
		}
		attribute.data.needsUpdate = true
	}

	// --- Lines and their pulse materials ---

	/** Resting opacity of a curve. Low because ~200 curves overlap and stack up. */
	const minOpacity = 0.08
	/** Pulse brightness lost per second. */
	const fadePerSecond = 0.6
	/** How far a pulse head moves per second, as a fraction of the curve. */
	const pulseSpeed = 0.06

	// Perceived tempo: how many onsets (hits) landed in the last few seconds.
	// Pulses travel faster in busy, driving passages and slower in sparse ones.
	/** Seconds of onsets counted for the tempo estimate. */
	const tempoWindow = 6
	/** Onsets per second that leave pulses at `pulseSpeed`. */
	const neutralOnsetRate = 3
	/** Range of the tempo speed-up/slow-down. */
	const minTempoScale = 0.5
	const maxTempoScale = 2
	/** How quickly pulse speed follows the tempo (per second). */
	const tempoEase = 0.5
	const onsetTimes: number[] = []
	let elapsed = 0
	let tempoScale = 1
	/**
	 * Length of a pulse's tail, as a fraction of the curve: short in sparse
	 * passages, long when the song is full. Shared by every curve.
	 */
	const minPulseTail = 0.03
	const maxPulseTail = 0.12
	/** How quickly the tail length follows the song's fullness (per second). */
	const tailEase = 0.5
	const pulseTail = uniform(minPulseTail)
	/** How far towards white a pulse head goes. */
	const pulseWhiten = 0.6
	/** Width in CSS pixels of an idle curve, and extra width at full pulse. */
	const baseWidth = 1.5
	const pulseWidth = 4

	const lines = Array.from({ length: iterations }, (_, i) => {
		const color = uniform(new Color())
		const head = uniform(0)
		const strength = uniform(0)

		// How far along the curve this fragment is: one instance per segment.
		const u = varying(float(instanceIndex).div(segments))
		// Distance behind the pulse head; nothing lights up ahead of it.
		const behind = head.sub(u)
		const glow = float(1)
			.sub(behind.div(pulseTail))
			.clamp()
			.pow(2)
			.mul(behind.greaterThanEqual(0).select(1, 0))
			.mul(strength)

		const material = new Line2NodeMaterial({
			transparent: true,
			linewidth: baseWidth,
		})
		material.opacityNode = glow.add(minOpacity).min(1)
		material.colorNode = vec4(mix(color, vec3(1), glow.mul(pulseWhiten)), 1)

		const line = new Line2(geometries[i], material)
		line.frustumCulled = false // The shape morphs, so its bounds go stale.
		line.position.set(Math.random(), Math.random(), Math.random())

		return { line, material, color, head, strength, animating: false }
	})

	onDestroy(() => {
		for (const geometry of geometries) geometry.dispose()
		for (const { material } of lines) material.dispose()
	})

	// --- Camera: rides along the freshest curve, looking at the centre ---

	/** Fraction of the curve the camera travels per second. */
	const cameraSpeed = 0.006
	let progress = 0
	const cameraPoint = [0, 0, 0]

	const animateCamera = (delta: number) => {
		shapeAt(progress, cameraPoint, 0)
		const shift = lines[0].line.position
		camera.current.position.set(
			cameraPoint[0] + shift.x,
			cameraPoint[1] + shift.y,
			cameraPoint[2] + shift.z
		)
		camera.current.lookAt(0, 0, 0)
		progress = (progress + cameraSpeed * delta) % 1
	}

	// --- Audio mapping ---

	// Each curve listens to one frequency, log-spaced across the range where
	// music has energy, so neighbouring curves follow neighbouring frequencies.
	const lowHz = 40
	const highHz = 10_000
	const curveHz = lines.map(
		(_, i) => lowHz * Math.pow(highHz / lowHz, i / (lines.length - 1))
	)

	// Only the strongest bands each frame light up, so clusters of neighbouring
	// curves (and so neighbouring hues) flash together at any volume.
	/** Fraction of curves that may be lit by one frame's loudest bands. */
	const topFraction = 0.12
	/** Most curves pulsing at once, so the scene never fills up. */
	const maxLitFraction = 0.25
	/** Below this level a band never lights its curve, even if it's on top. */
	const minLevel = 0.15
	const levels = new Float32Array(lines.length)
	const sortedLevels = new Float32Array(lines.length)
	const candidates: number[] = []

	// Palette: curves span a narrow band of related hues around a base hue,
	// which drifts to a new colour family on big moments.
	/** Hue range either side of the base hue (0-1 is the whole wheel). */
	const hueSpread = 0.1
	const saturation = 0.8
	const lightness = 0.5
	/** Shortest time between colour family changes. */
	const minFamilySeconds = 6
	/** Onset strength that counts as a big moment. */
	const bigOnset = 0.6
	/** How quickly the base hue moves to its target (per second). */
	const hueEase = 1.5

	let baseHue = Math.random()
	let targetHue = baseHue
	let sinceFamilyChange = 0

	/** Curve i's hue: spread evenly across ±hueSpread around the base hue. */
	const hueFor = (i: number) => {
		const offset = (i / (lines.length - 1) - 0.5) * 2 * hueSpread
		return (((baseHue + offset) % 1) + 1) % 1
	}

	const setColors = () => {
		for (let i = 0; i < lines.length; i += 1) {
			lines[i].color.value.setHSL(hueFor(i), saturation, lightness)
		}
	}
	setColors()

	useTask((delta) => {
		// --- Morph: drift the phases, faster when the music is louder ---
		const targetSpeed =
			baseMorphSpeed +
			(analyser.active ? analyser.energyCurve * energyMorphSpeed : 0)
		morphSpeed += (targetSpeed - morphSpeed) * Math.min(1, delta * morphEase)

		// --- Tempo: onset density sets how fast pulses travel ---
		elapsed += delta
		if (analyser.onset) onsetTimes.push(elapsed)
		while (onsetTimes.length > 0 && onsetTimes[0] < elapsed - tempoWindow) {
			onsetTimes.shift()
		}
		const onsetRate = onsetTimes.length / tempoWindow
		const targetTempoScale = analyser.active
			? MathUtils.clamp(
					onsetRate / neutralOnsetRate,
					minTempoScale,
					maxTempoScale
				)
			: 1
		tempoScale +=
			(targetTempoScale - tempoScale) * Math.min(1, delta * tempoEase)

		// --- Tail length: longer trails in fuller moments ---
		const fullness = analyser.active ? analyser.energyCurve : 0
		const targetTail = MathUtils.lerp(minPulseTail, maxPulseTail, fullness)
		pulseTail.value +=
			(targetTail - pulseTail.value) * Math.min(1, delta * tailEase)
		phase.x += phaseRates.x * morphSpeed * delta
		phase.y += phaseRates.y * morphSpeed * delta
		phase.z += phaseRates.z * morphSpeed * delta
		phase.a += phaseRates.a * morphSpeed * delta

		ringHead = (ringHead + 1) % geometries.length
		writeShape(geometries[ringHead])
		for (let i = 0; i < lines.length; i += 1) {
			lines[i].line.geometry =
				geometries[(ringHead - i + geometries.length) % geometries.length]
		}

		// --- Colour family: jump to a distinct family on a big hit, then ease ---
		sinceFamilyChange += delta
		if (
			analyser.onset &&
			analyser.onsetStrength >= bigOnset &&
			sinceFamilyChange >= minFamilySeconds
		) {
			targetHue = (targetHue + MathUtils.randFloat(0.25, 0.75)) % 1
			sinceFamilyChange = 0
		}

		// Ease along the shortest way round the colour wheel.
		let hueDelta = targetHue - baseHue
		hueDelta -= Math.round(hueDelta)
		if (Math.abs(hueDelta) > 0.0005) {
			baseHue = (baseHue + hueDelta * Math.min(1, delta * hueEase) + 1) % 1
			setColors()
		}

		// --- Which curves pulse: this frame's strongest bands ---
		for (let i = 0; i < lines.length; i += 1) {
			levels[i] = analyser.sampleHz(curveHz[i], false)
		}
		sortedLevels.set(levels)
		sortedLevels.sort()
		const threshold = Math.max(
			minLevel,
			sortedLevels[Math.floor(lines.length * (1 - topFraction))]
		)

		// Move and fade running pulses; collect idle curves loud enough to fire.
		let lit = 0
		candidates.length = 0
		for (let i = 0; i < lines.length; i += 1) {
			const entry = lines[i]
			if (entry.animating) {
				entry.strength.value -= fadePerSecond * delta
				entry.head.value += pulseSpeed * tempoScale * delta
				if (
					entry.strength.value > 0 &&
					entry.head.value < 1 + pulseTail.value
				) {
					lit += 1
					continue
				}
			}
			entry.animating = false
			entry.strength.value = 0
			if (analyser.active && levels[i] >= threshold) candidates.push(i)
		}

		// Fire the loudest first, up to the cap.
		candidates.sort((a, b) => levels[b] - levels[a])
		const maxLit = Math.floor(lines.length * maxLitFraction)
		for (const i of candidates) {
			if (lit >= maxLit) break
			const entry = lines[i]
			// Brighter the louder this curve's band is.
			entry.strength.value = Math.min(1, 0.6 + levels[i] * 0.4)
			entry.head.value = Math.random() * 0.8
			entry.animating = true
			lit += 1
		}

		// Pulsing curves widen with their pulse, so they stand out from the stack.
		for (const entry of lines) {
			entry.material.linewidth =
				baseWidth + pulseWidth * Math.max(0, entry.strength.value)
		}

		animateCamera(delta)
	})
</script>

<T.PerspectiveCamera
	makeDefault
	position.z={20}
/>

<T.AmbientLight intensity={0.6} />
<T.PointLight
	intensity={1}
	position={[10, 10, 10]}
/>

{#each lines as { line } (line.uuid)}
	<T
		is={line}
		dispose={false}
	/>
{/each}
