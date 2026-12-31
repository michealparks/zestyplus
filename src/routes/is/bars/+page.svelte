<script lang="ts">
	import {
		Color,
		InstancedBufferAttribute,
		InstancedMesh,
		Matrix4,
		OrthographicCamera,
	} from 'three'
	import { T, useTask, useThrelte } from '@threlte/core/webgpu'
	import { useAnalyser } from '#lib'

	let debug = false

	const { scene, size } = useThrelte()
	const analyser = useAnalyser()

	const count = 128
	const gap = 1
	const offset = (count * gap) / 2

	// LED segments: each bar is a column of cubes that appear as its spring
	// height reaches them. Unlit segments are scaled to zero, so only the lit
	// stack and the peak segment are drawn.
	const segments = 32
	const segmentStep = 1.25
	const segmentSize = 1
	/** Top lit segments that shade toward the hot tip colour. */
	const tipSize = 3
	/** Seconds a peak segment holds before it starts to fall. */
	const peakHold = 0.5
	/** Seconds per one-segment step as a peak falls. */
	const peakFallStep = 0.05

	const color = new Color()
	const matrix = new Matrix4()
	const mesh = new InstancedMesh(undefined, undefined, count * segments)
	// Filled every frame in the task below.
	const colors = new Float32Array(count * segments * 3)
	const instanceColor = new InstancedBufferAttribute(colors, 3)
	mesh.instanceColor = instanceColor

	// Per-bar colours, three floats each: lit, hot tip and peak.
	const litColors = new Float32Array(count * 3)
	const tipColors = new Float32Array(count * 3)
	const peakColors = new Float32Array(count * 3)

	for (let i = 0; i < count; i += 1) {
		// Red at the bass end, sweeping evenly through 80% of the hue wheel.
		const hue = (i / count) * 0.8
		color.setHSL(hue, 1, 0.5).toArray(litColors, i * 3)
		color.setHSL(hue, 1, 0.8).toArray(tipColors, i * 3)
		color.setHSL(hue, 1, 0.9).toArray(peakColors, i * 3)

		for (let s = 0; s < segments; s += 1) {
			// Every segment starts hidden (zero scale).
			matrix
				.makeScale(0, 0, 0)
				.setPosition(0, s * segmentStep, i * gap - offset)
			mesh.setMatrixAt(i * segments + s, matrix)
		}
	}

	mesh.instanceMatrix.needsUpdate = true

	// The matrices are pure translations, so showing or hiding a segment only
	// means writing its scale diagonal (elements 0, 5 and 10) as 1 or 0.
	const matrices = mesh.instanceMatrix.array as Float32Array
	const visible = new Uint8Array(count * segments)

	const peaks = new Int16Array(count).fill(-1)
	const peakTimers = new Float32Array(count)

	// Camera drift: a slow sway around the row and a gentle bob, a little
	// faster when the music is louder.
	const cameraRadius = Math.hypot(20, 20)
	const cameraAngle = Math.atan2(20, -20)
	const cameraHeight = 20
	const swayAmount = 0.35
	const bobAmount = 2

	// Bar springs: each bar chases its bin's level instead of copying it, so it
	// overshoots and settles. Damping below critical (2 * sqrt(stiffness) ≈ 35)
	// is what gives the bounce; raise it towards 35 for less wobble.
	const stiffness = 300
	const damping = 12
	const heights = new Float32Array(count)
	const velocities = new Float32Array(count)

	let camera = $state<OrthographicCamera>()
	let phase = 0

	useTask((delta) => {
		// 128 log-spaced bins, smoothed for bars.
		const spectrum = analyser.logSmooth01

		// Clamp the step so a dropped frame or a background tab can't blow up
		// the springs.
		const dt = Math.min(delta, 1 / 30)
		let matricesChanged = false

		for (let i = 0; i < count; i += 1) {
			const target = spectrum[i] ?? 0
			velocities[i] +=
				((target - heights[i]) * stiffness - velocities[i] * damping) * dt
			heights[i] += velocities[i] * dt

			const lit = Math.min(
				Math.max(Math.round(heights[i] * segments), 0),
				segments
			)

			// Peak: jumps to the top lit segment, holds, then falls a step at a time.
			if (lit - 1 >= peaks[i]) {
				peaks[i] = lit - 1
				peakTimers[i] = peakHold
			} else {
				peakTimers[i] -= dt
				// Stop at -1 (no peak) so the Int16 never wraps around.
				if (peakTimers[i] <= 0 && peaks[i] >= 0) {
					peaks[i] -= 1
					peakTimers[i] = peakFallStep
				}
			}

			const c = i * 3
			for (let s = 0; s < segments; s += 1) {
				const index = i * segments + s
				const show = s < lit || s === peaks[i] ? 1 : 0

				if (show !== visible[index]) {
					visible[index] = show
					const m = index * 16
					matrices[m] = matrices[m + 5] = matrices[m + 10] = show
					matricesChanged = true
				}

				const o = index * 3

				if (s < lit) {
					// 0 below the tip, rising to 1 at the top lit segment.
					const t = Math.max(0, (s - (lit - tipSize) + 1) / tipSize)
					for (let k = 0; k < 3; k += 1) {
						colors[o + k] =
							litColors[c + k] + (tipColors[c + k] - litColors[c + k]) * t
					}
				} else if (show) {
					colors[o] = peakColors[c]
					colors[o + 1] = peakColors[c + 1]
					colors[o + 2] = peakColors[c + 2]
				}
			}
		}

		instanceColor.needsUpdate = true
		if (matricesChanged) {
			mesh.instanceMatrix.needsUpdate = true
		}

		if (camera) {
			phase += delta * (0.15 + analyser.slowLevel * 0.25)
			const angle = cameraAngle + Math.sin(phase) * swayAmount
			camera.position.set(
				Math.cos(angle) * cameraRadius,
				cameraHeight + Math.sin(phase * 0.7) * bobAmount,
				Math.sin(angle) * cameraRadius
			)
			camera.lookAt(0, 0, 0)
		}
	})
</script>

<T.OrthographicCamera
	bind:ref={camera}
	makeDefault
	position={[-20, 20, 20]}
	zoom={$size.width / 120}
	oncreate={(ref) => ref.lookAt(0, 0, 0)}
	near={-200}
	far={200}
/>

<T.AmbientLight intensity={0.5} />

<T.DirectionalLight
	castShadow
	shadow.camera.left={-80}
	shadow.camera.right={80}
	shadow.camera.top={80}
	shadow.camera.bottom={-80}
	shadow.mapSize.width={2048}
	shadow.mapSize.height={2048}
	intensity={3}
	position={[30, 30, 10]}
>
	{#snippet children({ ref })}
		{#if debug}
			<T.DirectionalLightHelper
				args={[ref]}
				attach={scene}
			/>
		{/if}
	{/snippet}
</T.DirectionalLight>

<T.Mesh
	rotation.x={-Math.PI / 2}
	position.y={-0.02}
	receiveShadow
>
	<T.PlaneGeometry args={[500, 500]} />
	<T.MeshStandardMaterial color="black" />
</T.Mesh>

<T
	is={mesh}
	castShadow
	receiveShadow
>
	<T.BoxGeometry
		args={[0.5, segmentSize, 0.5]}
		oncreate={(ref) => {
			ref.translate(0, segmentSize / 2, 0)
		}}
	/>
	<T.MeshStandardMaterial />
</T>
