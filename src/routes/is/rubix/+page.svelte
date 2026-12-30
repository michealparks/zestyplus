<script lang="ts">
	import { useAnalyser } from '#lib'
	import { T, useTask, useThrelte } from '@threlte/core/webgpu'
	import {
		Color,
		Matrix4,
		Mesh,
		InstancedMesh,
		MeshPhysicalNodeMaterial,
		MeshStandardNodeMaterial,
		RectAreaLightNode,
		Data3DTexture,
		RedFormat,
		LinearFilter,
		RepeatWrapping,
		RectAreaLight,
		VolumeNodeMaterial,
		BoxGeometry,
		PlaneGeometry,
		BackSide,
		MeshBasicMaterial,
		MeshStandardMaterial,
		Layers,
		RenderPipeline,
		Quaternion,
		Vector3,
	} from 'three/webgpu'
	import {
		vec3,
		Fn,
		time,
		texture3D,
		screenUV,
		uniform,
		screenCoordinate,
		pass,
		instanceColor,
	} from 'three/tsl'

	import { ImprovedNoise } from 'three/addons/math/ImprovedNoise.js'
	import { RectAreaLightTexturesLib } from 'three/addons/lights/RectAreaLightTexturesLib.js'
	import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
	import { bayer16 } from 'three/addons/tsl/math/Bayer.js'
	import { gaussianBlur } from 'three/addons/tsl/display/GaussianBlurNode.js'
	import { bloom } from 'three/addons/tsl/display/BloomNode.js'
	import type Node from 'three/src/nodes/core/Node.js'

	const { camera, scene, renderer, autoRender, renderStage, size } =
		useThrelte()

	// The pipeline below renders the scene, so skip Threlte's own render.
	autoRender.set(false)
	$effect(() => () => autoRender.set(true))

	const analyser = useAnalyser()

	const LAYER_VOLUMETRIC_LIGHTING = 10

	// ---- Palette ----

	/** Six face colors, evenly spaced around a slowly drifting hue. */
	const faceColors = Array.from({ length: 6 }, () => new Color())
	let hue = Math.random()

	const updatePalette = () => {
		for (const [i, color] of faceColors.entries()) {
			color.setHSL((hue + i / 6) % 1, 1, 0.5)
		}
	}
	updatePalette()

	// ---- Volumetric fog ----

	function createTexture3D() {
		let i = 0

		const size = 128
		const data = new Uint8Array(size * size * size)

		const scale = 10
		const perlin = new ImprovedNoise()

		const repeatFactor = 5.0

		for (let z = 0; z < size; z++) {
			for (let y = 0; y < size; y++) {
				for (let x = 0; x < size; x++) {
					const nx = (x / size) * repeatFactor
					const ny = (y / size) * repeatFactor
					const nz = (z / size) * repeatFactor

					const noiseValue = perlin.noise(nx * scale, ny * scale, nz * scale)

					data[i] = 128 + 128 * noiseValue

					i += 1
				}
			}
		}

		const texture = new Data3DTexture(data, size, size, size)
		texture.format = RedFormat
		texture.minFilter = LinearFilter
		texture.magFilter = LinearFilter
		texture.wrapS = RepeatWrapping
		texture.wrapT = RepeatWrapping
		texture.unpackAlignment = 1
		texture.needsUpdate = true

		return texture
	}

	RectAreaLightNode.setLTC(RectAreaLightTexturesLib.init())

	const noiseTexture3D = createTexture3D()

	const smokeAmount = uniform(3.5)

	const volumetricMaterial = new VolumeNodeMaterial()
	volumetricMaterial.steps = 12
	volumetricMaterial.offsetNode = bayer16(screenCoordinate) // Add dithering to reduce banding
	volumetricMaterial.scatteringNode = Fn(
		({ positionRay }: { positionRay: Node<'vec3'> }) => {
			// Return the amount of fog based on the noise texture

			const timeScaled = vec3(time, 0, time.mul(0.3))

			const sampleGrain = (scale: number, timeScale = 1) =>
				texture3D(
					noiseTexture3D,
					positionRay.add(timeScaled.mul(timeScale)).mul(scale).mod(1),
					0
				).r.add(0.5)

			let density = sampleGrain(0.1)
			density = density.mul(sampleGrain(0.05, 1))
			density = density.mul(sampleGrain(0.02, 2))

			return smokeAmount.mix(1, density)
		}
	)

	const volumetricMesh = new Mesh(
		new BoxGeometry(100, 100, 100),
		volumetricMaterial
	)
	volumetricMesh.receiveShadow = true
	volumetricMesh.position.y = 20
	volumetricMesh.layers.disableAll()
	volumetricMesh.layers.enable(LAYER_VOLUMETRIC_LIGHTING)

	// ---- Light panels ----

	/** One panel per light; each takes a face color and a frequency band. */
	const panels = [
		new Vector3(0, -10, 0),
		new Vector3(-10, 0, 0),
		new Vector3(0, 0, -10),
	].map((position) => {
		const light = new RectAreaLight(0xffffff, 5, 4, 10)
		light.layers.enable(LAYER_VOLUMETRIC_LIGHTING)
		light.position.copy(position)
		light.lookAt(0, 0, 0)

		const geometry = new PlaneGeometry(4, 10)
		const frontMaterial = new MeshBasicMaterial({ side: BackSide })
		const backMaterial = new MeshStandardMaterial({ color: 0x111111 })

		const backSide = new Mesh(geometry, backMaterial)
		backSide.position.set(0, 0, 0.08)

		const frontSide = new Mesh(geometry, frontMaterial)
		frontSide.position.set(0, 0, 0.01)

		light.add(backSide)
		light.add(frontSide)

		return { light, frontMaterial }
	})

	// ---- The cube ----

	/** Each cubie's resting transform: an exact 90° rotation and grid position. */
	const cubieBase: Matrix4[] = []
	for (let x = -1; x <= 1; x += 1) {
		for (let y = -1; y <= 1; y += 1) {
			for (let z = -1; z <= 1; z += 1) {
				// The core is never seen.
				if (x === 0 && y === 0 && z === 0) continue
				cubieBase.push(new Matrix4().makeTranslation(x, y, z))
			}
		}
	}
	const cubieCount = cubieBase.length
	const cubieWorld = cubieBase.map(() => new Matrix4())

	const faceNormals = [
		new Vector3(1, 0, 0),
		new Vector3(-1, 0, 0),
		new Vector3(0, 1, 0),
		new Vector3(0, -1, 0),
		new Vector3(0, 0, 1),
		new Vector3(0, 0, -1),
	]

	/** Stickers ride on a cubie, and keep the color of the face they began on. */
	const stickerOwner: number[] = []
	const stickerLocal: Matrix4[] = []
	const stickerFace: number[] = []
	{
		const position = new Vector3()
		const quaternion = new Quaternion()
		const unitScale = new Vector3(1, 1, 1)
		const forward = new Vector3(0, 0, 1)

		for (const [owner, base] of cubieBase.entries()) {
			position.setFromMatrixPosition(base)
			for (const [face, normal] of faceNormals.entries()) {
				if (position.dot(normal) !== 1) continue
				quaternion.setFromUnitVectors(forward, normal)
				stickerOwner.push(owner)
				stickerFace.push(face)
				stickerLocal.push(
					new Matrix4().compose(
						normal.clone().multiplyScalar(0.48),
						quaternion,
						unitScale
					)
				)
			}
		}
	}
	const stickerCount = stickerOwner.length
	const stickerFlash = new Float32Array(stickerCount)

	const cubies = new InstancedMesh(
		new RoundedBoxGeometry(0.94, 0.94, 0.94, 4, 0.08),
		new MeshPhysicalNodeMaterial({
			color: 0x0a0a0c,
			roughness: 0.35,
			metalness: 0.2,
			clearcoat: 1,
			clearcoatRoughness: 0.08,
		}),
		cubieCount
	)
	cubies.frustumCulled = false

	const stickerGlow = uniform(0.5)
	const stickerMaterial = new MeshStandardNodeMaterial({
		roughness: 0.25,
		metalness: 0,
	})
	stickerMaterial.emissiveNode = instanceColor.mul(stickerGlow)

	const stickers = new InstancedMesh(
		new RoundedBoxGeometry(0.78, 0.78, 0.04, 2, 0.015),
		stickerMaterial,
		stickerCount
	)
	stickers.frustumCulled = false

	// Create instanceColor before the material compiles.
	for (let i = 0; i < stickerCount; i += 1) {
		stickers.setColorAt(i, faceColors[stickerFace[i]])
	}

	// ---- Turns ----

	const axes = [
		new Vector3(1, 0, 0),
		new Vector3(0, 1, 0),
		new Vector3(0, 0, 1),
	]

	interface Turn {
		axis: number
		layer: number
		/** Full turn angle: ±90°, sometimes ±180°. */
		angle: number
		/** Progress, 0..1. */
		t: number
		duration: number
	}

	let turn: Turn | undefined
	/** Hits that arrived mid-turn, played right after. */
	let queuedTurns = 0
	let sinceTurn = 0
	let lastAxis = -1
	let lastLayer = 0

	/** Which cubies are in the turning layer. */
	const turning = new Uint8Array(cubieCount)
	const turnRotation = new Matrix4()

	const startTurn = (duration: number) => {
		let axis: number
		let layer: number
		// Never turn the same layer twice in a row; it can look like an undo.
		do {
			axis = Math.floor(Math.random() * 3)
			layer = Math.floor(Math.random() * 3) - 1
		} while (axis === lastAxis && layer === lastLayer)
		lastAxis = axis
		lastLayer = layer

		for (let i = 0; i < cubieCount; i += 1) {
			turning[i] =
				Math.round(cubieBase[i].elements[12 + axis]) === layer ? 1 : 0
		}

		const double = Math.random() < 0.15
		const direction = Math.random() < 0.5 ? 1 : -1

		turn = {
			axis,
			layer,
			angle: direction * (Math.PI / 2) * (double ? 2 : 1),
			t: 0,
			duration: double ? duration * 1.5 : duration,
		}
		sinceTurn = 0
	}

	const finishTurn = (finished: Turn) => {
		turnRotation.makeRotationAxis(axes[finished.axis], finished.angle)
		for (let i = 0; i < cubieCount; i += 1) {
			if (!turning[i]) continue
			const base = cubieBase[i].premultiply(turnRotation)
			// Every entry of a 90° turn on the grid is an integer: snap away drift.
			const e = base.elements
			for (let k = 0; k < 16; k += 1) e[k] = Math.round(e[k])
		}
	}

	/** Snaps in fast, overshoots a touch, and settles. */
	const easeOutBack = (t: number) => {
		const c1 = 1.4
		const c3 = c1 + 1
		return 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2
	}

	// ---- Post-processing ----

	const postProcessing = new RenderPipeline(renderer)

	$effect(() => {
		postProcessing.renderer.setSize($size.width, $size.height)
	})

	const volumetricLightingIntensity = uniform(1)
	const bloomStrength = uniform(0.6)

	const volumetricLayer = new Layers()
	volumetricLayer.disableAll()
	volumetricLayer.enable(LAYER_VOLUMETRIC_LIGHTING)

	$effect(() => {
		if (!$camera) return

		const scenePass = pass(scene, $camera)
		const sceneColor = scenePass.getTextureNode()
		const sceneDepth = scenePass.getTextureNode('depth')

		// Occlude the fog with the scene's depth.
		volumetricMaterial.depthNode = sceneDepth.sample(screenUV)

		const volumetricPass = pass(scene, $camera, { depthBuffer: false })
		volumetricPass.setLayers(volumetricLayer)
		volumetricPass.setResolutionScale(0.25)

		const blurredVolumetricPass = gaussianBlur(volumetricPass, uniform(0.6))

		// Only the bright stickers and panels clear the threshold.
		const bloomPass = bloom(sceneColor, 1, 0.4, 0.5)
		bloomPass.strength = bloomStrength

		postProcessing.outputNode = sceneColor
			.add(bloomPass)
			.add(blurredVolumetricPass.mul(volumetricLightingIntensity))

		return () => {
			scenePass.dispose()
			volumetricPass.dispose()
			bloomPass.dispose()
		}
	})

	// ---- Frame ----

	const stickerColor = new Color()
	const stickerMatrix = new Matrix4()
	let orbit = Math.random() * Math.PI * 2

	useTask((dt) => {
		const energy = analyser.energyCurve
		const kick = analyser.kick

		// Turns: one per kick or snare, and an idle turn now and then so the
		// cube keeps solving itself in the quiet.
		if (analyser.kickOnset || analyser.snareOnset) {
			queuedTurns = Math.min(queuedTurns + 1, 2)
		}

		sinceTurn += dt
		const turnDuration = analyser.active ? 0.32 - energy * 0.12 : 0.6

		if (!turn) {
			if (queuedTurns > 0) {
				queuedTurns -= 1
				startTurn(turnDuration)
			} else if (sinceTurn > (analyser.active ? 1.5 : 1.2)) {
				startTurn(turnDuration)
			}
		}

		let lift = 0
		if (turn) {
			turn.t = Math.min(1, turn.t + dt / turn.duration)
			turnRotation.makeRotationAxis(
				axes[turn.axis],
				turn.angle * easeOutBack(turn.t)
			)
			// Outer layers pull out a little as they turn.
			lift = turn.layer * Math.sin(Math.PI * turn.t) * 0.15

			if (turn.t >= 1) {
				finishTurn(turn)
				turn = undefined
				lift = 0
			}
		}

		// Bass pushes the cubies apart; kicks punch them out further.
		const spread = 1.06 + analyser.sampleHz(70) * 0.35 + kick * 0.25

		for (let i = 0; i < cubieCount; i += 1) {
			const world = cubieWorld[i].copy(cubieBase[i])
			if (turn && turning[i]) world.premultiply(turnRotation)

			const e = world.elements
			e[12] *= spread
			e[13] *= spread
			e[14] *= spread
			if (turn && turning[i]) e[12 + turn.axis] += lift

			cubies.setMatrixAt(i, world)
		}
		cubies.instanceMatrix.needsUpdate = true

		// Stickers: drifting palette, and hats sparkle a couple at random.
		hue = (hue + dt * 0.02) % 1
		updatePalette()

		if (analyser.hatOnset) {
			for (let n = 0; n < 2; n += 1) {
				stickerFlash[Math.floor(Math.random() * stickerCount)] = 1
			}
		}

		const flashDecay = Math.exp(-dt * 6)
		for (let i = 0; i < stickerCount; i += 1) {
			stickerMatrix.multiplyMatrices(
				cubieWorld[stickerOwner[i]],
				stickerLocal[i]
			)
			stickers.setMatrixAt(i, stickerMatrix)

			stickerFlash[i] *= flashDecay
			stickerColor
				.copy(faceColors[stickerFace[i]])
				.multiplyScalar(1 + stickerFlash[i] * 4)
			stickers.setColorAt(i, stickerColor)
		}
		stickers.instanceMatrix.needsUpdate = true
		if (stickers.instanceColor) stickers.instanceColor.needsUpdate = true

		stickerGlow.value = 0.12 + energy * 0.3 + kick * 0.6
		bloomStrength.value = 0.35 + kick * 0.5

		// Panels: bass, mids and highs, in three of the face colors.
		const { bands } = analyser
		const levels = [bands.bass, bands.mid, bands.treble]
		for (const [i, { light, frontMaterial }] of panels.entries()) {
			light.color.copy(faceColors[i * 2])
			light.intensity = 2 + levels[i] * 10
			frontMaterial.color
				.copy(light.color)
				.multiplyScalar(0.3 + levels[i] * 0.7)
		}
		volumetricLightingIntensity.value = 0.7 + kick * 0.6

		// Orbit, faster with the music, with a little push-in on kicks.
		orbit += dt * (0.12 + energy * 0.35)
		const radius = 8.5 - kick * 0.4
		camera.current.position.set(
			Math.sin(orbit) * radius,
			1.5 + Math.sin(orbit * 0.37) * 2.5,
			Math.cos(orbit) * radius
		)
		camera.current.lookAt(0, 0, 0)
	})

	useTask(() => postProcessing.render(), { stage: renderStage })
</script>

<T.PerspectiveCamera
	makeDefault
	position.y={1}
	position.z={10}
	oncreate={(ref) => ref.lookAt(0, 0, 0)}
/>

<T.AmbientLight intensity={0.15} />
<T.DirectionalLight
	intensity={1}
	position={[0, 3, 0]}
/>
<T.DirectionalLight
	intensity={0.5}
	position={[0, 3, 2]}
/>
<T.DirectionalLight
	intensity={0.25}
	position={[2, 1, 2]}
/>

<T is={cubies} />
<T is={stickers} />

{#each panels as { light } (light.id)}
	<T is={light} />
{/each}

<T is={volumetricMesh} />
