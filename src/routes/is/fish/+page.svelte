<script lang="ts">
	import {
		Box3,
		BufferAttribute,
		DirectionalLight,
		DynamicDrawUsage,
		InstancedBufferAttribute,
		InstancedMesh,
		MeshStandardNodeMaterial,
		NeutralToneMapping,
		Object3D,
		Vector3,
		type BufferGeometry,
		type PerspectiveCamera,
		type Mesh,
		type MeshStandardMaterial,
	} from 'three/webgpu'
	import {
		attribute,
		color,
		mix,
		positionGeometry,
		positionLocal,
		screenUV,
		sin,
		uniform,
		vec3,
	} from 'three/tsl'
	import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
	import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
	import type Node from 'three/src/nodes/core/Node.js'
	import { T, useLoader, useTask, useThrelte } from '@threlte/core/webgpu'
	import { useSuspense } from '@threlte/extras/webgpu'
	import { untrack } from 'svelte'
	import { useAnalyser } from '#lib'
	import { usePostProcessing } from '#lib/hooks/postprocessing.svelte.js'
	import { createCameraRig, updateCameraRig } from './camera'
	import { createUnderwater, lightDirection } from './underwater'
	import { createBubbles } from './bubbles'
	import { createParticles } from './particles'
	import { absorptionFog, withSnellsWindow } from './water'
	import {
		cameraZ,
		createShoal,
		fov,
		updateShoals,
		type Music,
		type Species,
		type Stroke,
	} from './swim'

	// An aquarium where each species swims to its own part of the music. Every
	// drum hit is a stronger stroke that eases back into a glide; the
	// big animals swell with the bass.

	const analyser = useAnalyser()
	const { scene, size, toneMapping } = useThrelte()

	// ---- Tuning ----
	const species: Species[] = [
		// prettier-ignore
		{ model: 'Fish1', stroke: 'side', listens: 'hat', length: 1.3, count: 22, schools: 2, spread: 3.2, speed: 2.6, turn: 0.9, beat: 1.8, bend: 0.13, depth: [8, -10] },
		// prettier-ignore
		{ model: 'Fish2', stroke: 'side', listens: 'kick', length: 1.5, count: 18, schools: 2, spread: 3.5, speed: 2.2, turn: 0.8, beat: 1.5, bend: 0.12, depth: [6, -14] },
		// prettier-ignore
		{ model: 'Fish3', stroke: 'side', listens: 'snare', length: 1.1, count: 10, schools: 3, spread: 2, speed: 1.8, turn: 1, beat: 2, bend: 0.13, depth: [10, -4] },
		// prettier-ignore
		{ model: 'Dolphin', stroke: 'up', listens: 'bass', length: 4.5, count: 3, schools: 1, spread: 4, speed: 4, turn: 0.6, beat: 0.8, bend: 0.1, depth: [2, -16] },
		// prettier-ignore
		{ model: 'MantaRay', stroke: 'wings', listens: 'bass', length: 5, count: 1, schools: 2, spread: 0, speed: 1.8, turn: 0.35, beat: 0.4, bend: 0.22, depth: [2, -14] },
		// prettier-ignore
		{ model: 'Shark', stroke: 'side', listens: 'kick', length: 6, count: 1, schools: 1, spread: 0, speed: 2.8, turn: 0.45, beat: 0.6, bend: 0.09, depth: [0, -14], clearance: 5 },
		// prettier-ignore
		{ model: 'Whale', stroke: 'up', listens: 'bass', length: 15, count: 1, schools: 1, spread: 0, speed: 1.8, turn: 0.18, beat: 0.2, bend: 0.08, depth: [-18, -30], clearance: 9 },
	]
	$effect(() => {
		const previous = toneMapping.current
		toneMapping.set(NeutralToneMapping)
		return () => toneMapping.set(previous)
	})

	/**
	 * World heights of the camera's right, up and forward axes, the first two
	 * scaled to the edges of the view. Together they give the slope of the
	 * line of sight through each pixel.
	 */
	const viewSlope = uniform(new Vector3(0, 0, 0))
	const viewEdges = uniform(new Vector3(1, 1, 1))

	// Bright at the surface, dark below, whichever way the camera tilts. The
	// fog is the same gradient, so distant fish melt into the water behind them.
	const ray = vec3(screenUV.x.mul(2).sub(1), screenUV.y.mul(-2).add(1), 1).mul(
		viewEdges
	)
	const slope = ray.dot(viewSlope).div(ray.length())
	// It deepens to navy in quiet music and clears to turquoise in loud.
	const daylight = uniform(0)
	const waterAt = (slope: Node<'float'>) =>
		mix(
			mix(
				mix(color('#02142b'), color('#083b5c'), daylight),
				mix(color('#17698f'), color('#45c6de'), daylight),
				slope.smoothstep(-0.75, 0.6)
			),
			mix(color('#6cc3da'), color('#a6ebf3'), daylight),
			slope.smoothstep(0.42, 1)
		)
	const water = waterAt(slope)
	$effect(() => {
		scene.backgroundNode = withSnellsWindow(water)
		scene.fogNode = absorptionFog(water)
		return () => {
			scene.backgroundNode = null
			scene.fogNode = null
		}
	})

	/**
	 * Joins a model's parts into one geometry, with their materials' colours
	 * baked into the vertices, so each species draws in a single call. The
	 * result is centred, one unit long, and faces +z.
	 */
	const mergeModel = (model: Object3D): BufferGeometry => {
		model.updateMatrixWorld(true)
		const parts: BufferGeometry[] = []
		model.traverse((object) => {
			const mesh = object as Mesh
			if (!mesh.isMesh) return
			const part = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld)
			const { color } = mesh.material as MeshStandardMaterial
			const { count } = part.getAttribute('position')
			const colors = new Float32Array(count * 3)
			for (let i = 0; i < count; i += 1) color.toArray(colors, i * 3)
			part.setAttribute('color', new BufferAttribute(colors, 3))
			parts.push(part)
		})

		const geometry = mergeGeometries(parts)
		for (const part of parts) part.dispose()

		const bounds = new Box3().setFromBufferAttribute(
			geometry.getAttribute('position') as BufferAttribute
		)
		const center = bounds.getCenter(new Vector3())
		const { z: length } = bounds.getSize(new Vector3())
		return geometry
			.translate(-center.x, -center.y, -center.z)
			.scale(1 / length, 1 / length, 1 / length)
	}

	/**
	 * Bends the body on the GPU. Each instance's `swim` attribute holds the
	 * world direction its body bends in (scaled to its size and effort), and its
	 * phase.
	 */
	const createMaterial = (stroke: Stroke, bend: number) => {
		const swim = attribute<'vec4'>('swim', 'vec4')
		// 0 at the nose, 1 at the tail; or 0 at the spine, 1 at a wing tip.
		const reach =
			stroke === 'wings'
				? positionGeometry.x.abs().mul(3)
				: positionGeometry.z.oneMinus().sub(0.5)
		// The wave travels outwards, and grows as it goes.
		const wave = sin(swim.w.sub(reach.mul(stroke === 'wings' ? 1.5 : 3)))
		const amount = wave.mul(reach.mul(reach).mul(0.9).add(0.1)).mul(bend)

		const material = new MeshStandardNodeMaterial({
			vertexColors: true,
			roughness: 0.55,
			// Lighting then follows the bent surface, and suits the low-poly models.
			flatShading: true,
		})
		material.positionNode = positionLocal.add(swim.xyz.mul(amount))
		return material
	}

	const suspend = useSuspense()
	const models = suspend(
		useLoader(GLTFLoader).load(
			species.map(({ model }) => `/glb/fish/${model}.glb`)
		)
	)

	const aspect = $derived($size.width / Math.max(1, $size.height))

	const shoals = species.map((kind) =>
		createShoal(
			kind,
			untrack(() => aspect)
		)
	)

	const meshes = $derived.by(() => {
		if (!$models) return []
		return $models.map((gltf, i) => {
			const { stroke, bend } = species[i]
			const { length: count } = shoals[i].fish
			const geometry = mergeModel(gltf.scene)
			const swim = new InstancedBufferAttribute(new Float32Array(count * 4), 4)
			swim.setUsage(DynamicDrawUsage)
			geometry.setAttribute('swim', swim)
			const mesh = new InstancedMesh(
				geometry,
				createMaterial(stroke, bend),
				count
			)
			mesh.instanceMatrix.setUsage(DynamicDrawUsage)
			// The instances roam, so the mesh's own bounds mean nothing.
			mesh.frustumCulled = false
			mesh.castShadow = true
			mesh.receiveShadow = true
			return { mesh, swim }
		})
	})

	$effect(() => {
		const current = meshes
		return () => {
			// Threlte disposes the meshes, but not what they're made of.
			for (const { mesh } of current) {
				mesh.geometry.dispose()
				mesh.material.dispose()
			}
		}
	})

	const bubbles = createBubbles(waterAt)
	$effect(() => bubbles.dispose)

	const dummy = new Object3D()
	const ahead = new Vector3()
	const music: Music = {
		pace: 1,
		playing: 0,
		hits: { kick: 0, snare: 0, hat: 0 },
		bass: 0,
	}
	/**
	 * Tracks one frequency range's raw level, and returns how many decibels it
	 * has jumped above where it was over the last moment.
	 */
	const createRise = (low: number, high: number) => {
		let usual = -100
		return (dt: number) => {
			const { spectrumDb, current } = analyser
			if (!current) return 0
			const binHz = current.context.sampleRate / current.fftSize
			const from = Math.floor(low / binHz)
			const to = Math.min(spectrumDb.length, Math.ceil(high / binHz))
			let sum = 0
			// Silence reads as -Infinity.
			for (let i = from; i < to; i += 1) sum += Math.max(-100, spectrumDb[i])
			const level = to > from ? sum / (to - from) : -100
			const rise = level - usual
			usual += rise * (1 - Math.exp(-dt * 8))
			return rise
		}
	}
	const snareRise = createRise(1500, 4000)
	const hatRise = createRise(8000, 14_000)

	/**
	 * One drum often trips several detectors: a kick's click reaches the snare's
	 * range, and a snare's rattle the hat's. Credit each hit to a single drum, so
	 * each species moves on its own.
	 */
	let sinceKick = Infinity
	const readHits = (dt: number) => {
		const { hits } = music
		const snareLike = snareRise(dt) > hatRise(dt)
		sinceKick = analyser.kickOnset ? 0 : sinceKick + dt
		// A kick's click can land a frame or two after its thump.
		const kicking = sinceKick < 0.06

		hits.kick = analyser.kickOnset ? analyser.kick : 0
		hits.snare =
			analyser.snareOnset && snareLike && !kicking ? analyser.snare : 0
		hits.hat = analyser.hatOnset && !snareLike && !kicking ? analyser.hat : 0
	}

	// Specks drifting in the water.
	const particles = createParticles()
	$effect(() => particles.dispose)

	// Shimmer, light shafts and depth of field over the finished scene.
	const underwater = createUnderwater()
	usePostProcessing(({ scene, camera }) => underwater.build(scene, camera))

	const cameraRig = createCameraRig()
	let cameraRef = $state.raw<PerspectiveCamera>()

	// ---- Sun shadows ----
	// The shadow map covers a square of water centred a little ahead of the
	// camera, where the fish in view are, and follows it as it travels.
	let sun = $state.raw<DirectionalLight>()
	/** Half the width of the shadowed square, and how far ahead it's centred. */
	const shadowReach = 30
	const shadowAhead = 18
	const shadowMapSize = 2048
	/** How far up the light's beam the sun sits from the square's centre. */
	const sunDistance = 70
	const shadowCenter = new Vector3()
	const forward = new Vector3()
	// The shadow camera's own axes. Moving its centre only in whole shadow-map
	// texels along them keeps the shadows from crawling as the camera moves.
	const shadowZ = lightDirection.clone().negate()
	const shadowX = new Vector3(0, 1, 0).cross(shadowZ).normalize()
	const shadowY = new Vector3().crossVectors(shadowZ, shadowX)
	const texel = (shadowReach * 2) / shadowMapSize
	const snap = (center: Vector3, axis: Vector3) => {
		const along = center.dot(axis)
		center.addScaledVector(axis, Math.round(along / texel) * texel - along)
	}
	const tanHalfFov = Math.tan(((fov / 2) * Math.PI) / 180)
	let time = 0
	/** Brightness of the light shafts, 0 to 1: a slow swell on the bass. */
	let shaftLight = 0

	useTask((delta) => {
		// Don't let everything leap after the tab has been in the background.
		const dt = Math.min(delta, 0.1)
		time += dt

		const pace = 0.8 + analyser.energyCurve
		const ease = 1 - Math.exp(-dt * 1.5)
		music.pace += (pace - music.pace) * ease
		music.playing += ((analyser.active ? 1 : 0) - music.playing) * ease
		readHits(dt)
		music.bass = analyser.bands.bass
		updateShoals(shoals, cameraRig.position, music, aspect, time, dt)

		for (let s = 0; s < meshes.length; s += 1) {
			const { mesh, swim } = meshes[s]
			const { species, fish } = shoals[s]
			// Column of the instance matrix that the body bends along: x or y.
			const axis = species.stroke === 'side' ? 0 : 4

			for (let i = 0; i < fish.length; i += 1) {
				const { position, velocity, scale, phase, effort, bank } = fish[i]
				dummy.position.copy(position)
				dummy.lookAt(ahead.copy(position).add(velocity))
				dummy.rotateZ(bank)
				dummy.scale.setScalar(species.length * scale)
				dummy.updateMatrix()
				mesh.setMatrixAt(i, dummy.matrix)
				const { elements } = dummy.matrix
				swim.setXYZW(
					i,
					elements[axis] * effort,
					elements[axis + 1] * effort,
					elements[axis + 2] * effort,
					phase
				)
			}
			mesh.instanceMatrix.needsUpdate = true
			swim.needsUpdate = true
		}

		// The whole tank brightens over several seconds as a song builds. The
		// shafts swell faster, on the bass, with a little shimmer from the highs.
		const brightness = Math.min(1, analyser.energyCurve * 1.7)
		daylight.value += (brightness - daylight.value) * (1 - Math.exp(-dt * 0.5))
		const { bass, treble } = analyser.bands
		const shaftGoal = Math.min(1, bass * 0.8 + treble * 0.3)
		shaftLight +=
			(shaftGoal - shaftLight) *
			(1 - Math.exp(-dt * (shaftGoal > shaftLight ? 5 : 1.8)))

		updateCameraRig(cameraRig, shoals, analyser.energyCurve, time, dt)
		const { position: eye, rotation } = cameraRig
		if (cameraRef) {
			cameraRef.position.copy(eye)
			cameraRef.rotation.set(rotation.pitch, rotation.yaw, rotation.roll, 'YXZ')
			cameraRef.updateMatrixWorld()
			// Second row of the matrix: how far up each axis points.
			const { elements } = cameraRef.matrixWorld
			viewSlope.value.set(elements[1], elements[5], -elements[9])
			viewEdges.value.set(tanHalfFov * aspect, tanHalfFov, 1)
			underwater.update(cameraRef, shaftLight)

			if (sun) {
				cameraRef.getWorldDirection(forward)
				shadowCenter.copy(eye).addScaledVector(forward, shadowAhead)
				snap(shadowCenter, shadowX)
				snap(shadowCenter, shadowY)
				sun.target.position.copy(shadowCenter)
				sun.target.updateMatrixWorld()
				sun.position
					.copy(shadowCenter)
					.addScaledVector(lightDirection, -sunDistance)
			}
		}

		bubbles.update(
			{
				eye,
				yaw: rotation.yaw,
				pitch: rotation.pitch,
				halfWidth: tanHalfFov * aspect,
				halfHeight: tanHalfFov,
			},
			music.pace,
			music.hits.snare,
			time,
			dt
		)
	})
</script>

<T.PerspectiveCamera
	makeDefault
	bind:ref={cameraRef}
	{fov}
	position.z={cameraZ}
/>

<!-- Light filtering down from the surface, with blue bouncing back up. -->
<T.HemisphereLight args={['#c8f4ff', '#1b4a6b', 2]} />
<!-- Placed each frame, along the same slant as the light shafts. Water
	scatters light into the shadows, so they're soft and only part-dark. -->
<T.DirectionalLight
	bind:ref={sun}
	color="#fff6e0"
	intensity={3}
	castShadow
	shadow.mapSize.width={shadowMapSize}
	shadow.mapSize.height={shadowMapSize}
	shadow.camera.left={-shadowReach}
	shadow.camera.right={shadowReach}
	shadow.camera.top={shadowReach}
	shadow.camera.bottom={-shadowReach}
	shadow.camera.near={1}
	shadow.camera.far={sunDistance * 2}
	shadow.bias={-0.0005}
	shadow.normalBias={0.04}
	shadow.radius={4}
	shadow.intensity={0.75}
/>

{#each meshes as { mesh } (mesh)}
	<T is={mesh} />
{/each}

<T is={bubbles.mesh} />
<T is={particles.sprite} />
