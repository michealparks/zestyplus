<script lang="ts">
	import { useAnalyser } from '#lib'
	import { T, useTask, useThrelte } from '@threlte/core/webgpu'
	import {
		Color,
		Matrix4,
		Mesh,
		InstancedMesh,
		MeshPhysicalNodeMaterial,
		ExtrudeGeometry,
		Shape,
		RectAreaLightNode,
		Data3DTexture,
		RedFormat,
		LinearFilter,
		RepeatWrapping,
		RectAreaLight,
		VolumeNodeMaterial,
		BoxGeometry,
		Layers,
		RenderPipeline,
		Quaternion,
		Vector3,
		Sprite,
		SpriteNodeMaterial,
		InstancedBufferAttribute,
		DynamicDrawUsage,
		AdditiveBlending,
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
		instancedBufferAttribute,
		uv,
		vec2,
		vec4,
		cameraPosition,
		smoothstep,
		mix,
		clamp,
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
	/** How far the cube has fallen; the fog scrolls up by this much. */
	const fallOffset = uniform(0)

	const volumetricMaterial = new VolumeNodeMaterial()
	volumetricMaterial.steps = 16
	volumetricMaterial.offsetNode = bayer16(screenCoordinate) // Add dithering to reduce banding
	volumetricMaterial.scatteringNode = Fn(
		({ positionRay }: { positionRay: Node<'vec3'> }) => {
			// Fog density from three octaves of noise. It rises with the fall,
			// and drifts sideways a little so it churns as it goes.
			const fallen = positionRay
				.sub(vec3(0, fallOffset, 0))
				.add(vec3(time.mul(0.15), 0, time.mul(0.05)))

			const sampleGrain = (scale: number) =>
				texture3D(noiseTexture3D, fallen.mul(scale).mod(1), 0).r.add(0.5)

			let density = sampleGrain(0.25)
			density = density.mul(sampleGrain(0.125))
			density = density.mul(sampleGrain(0.0625))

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

	// ---- Lights ----

	/**
	 * Unseen area lights around the cube. They light the fog and reflect in
	 * the cubies, and rise past with the fog, so the fall reads as motion;
	 * each takes a face color and a frequency band.
	 */
	const lightRadius = 9
	/** Lights rise through this much height, then wrap back to the bottom. */
	const lightSpan = 28

	const areaLights = [0, 1, 2].map(() => {
		const light = new RectAreaLight(0xffffff, 5, 10, 6)
		light.layers.enable(LAYER_VOLUMETRIC_LIGHTING)
		return light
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
				// Each sticker is placed a little off: shifted and twisted by a
				// hair, as if applied by hand.
				const twist = new Quaternion().setFromAxisAngle(
					forward,
					(Math.random() - 0.5) * 0.04
				)
				const nudge = new Vector3(
					(Math.random() - 0.5) * 0.024,
					(Math.random() - 0.5) * 0.024,
					0
				).applyQuaternion(quaternion)
				stickerLocal.push(
					new Matrix4().compose(
						normal.clone().multiplyScalar(0.5).add(nudge),
						quaternion.clone().multiply(twist),
						unitScale
					)
				)
			}
		}
	}
	const stickerCount = stickerOwner.length
	const stickerFlash = new Float32Array(stickerCount)

	/**
	 * Each sticker listens to its own slice of the spectrum, log-spaced from
	 * lowHz to highHz. Solved, the faces run low to high, each face a band
	 * laid out row by row; turns scatter them.
	 */
	const lowHz = 40
	// Most music has little up top, so stop where there's still plenty.
	const highHz = 8_000
	const stickerHz = new Float32Array(stickerCount)
	const stickerLevel = new Float32Array(stickerCount)
	/**
	 * Stickers flash when their band jumps above where it's been lately, and
	 * fade after, so steady sound (held notes, pads) leaves them dark.
	 */
	/** Each sticker's band, averaged over the last moment. */
	const stickerAverage = new Float32Array(stickerCount)
	/** How quickly that average catches up, per second. */
	const stickerAverageRate = 2
	/**
	 * Each sticker's biggest recent jump. Measuring against it lets treble
	 * stickers flash as often as bass ones.
	 */
	const stickerPeak = new Float32Array(stickerCount)
	/** How long (s) a sticker's peak jump takes to fade by about two thirds. */
	const stickerPeakDecay = 5
	/** The smallest a peak jump can be, so faint flicker stays dark. */
	const stickerPeakFloor = 0.06
	/** How quickly a lit sticker fades back, per second. */
	const stickerFade = 2.5
	/** Half-width of the band each sticker averages, as a frequency ratio. */
	const stickerBandSpread = 2 ** (1 / 6)
	{
		const slot = (i: number) => {
			const p = new Vector3().setFromMatrixPosition(cubieBase[stickerOwner[i]])
			const axis = Math.floor(stickerFace[i] / 2)
			const [u, v] = [0, 1, 2].filter((a) => a !== axis)
			return (
				stickerFace[i] * 9 + (p.getComponent(v) + 1) * 3 + p.getComponent(u) + 1
			)
		}
		const order = Array.from({ length: stickerCount }, (_, i) => i).sort(
			(a, b) => slot(a) - slot(b)
		)
		for (const [rank, i] of order.entries()) {
			stickerHz[i] = lowHz * (highHz / lowHz) ** (rank / (stickerCount - 1))
		}
	}

	const cubies = new InstancedMesh(
		new RoundedBoxGeometry(0.98, 0.98, 0.98, 4, 0.06),
		// Satin black plastic, like a real cube's body.
		new MeshPhysicalNodeMaterial({
			color: 0x111114,
			roughness: 0.45,
			metalness: 0,
			clearcoat: 0.25,
			clearcoatRoughness: 0.35,
		}),
		cubieCount
	)
	cubies.frustumCulled = false

	// Stickers: thin vinyl squares with rounded corners, covering most of the
	// face and leaving a slim black border, as on a real cube.
	const stickerSize = 0.86
	const stickerCorner = 0.08
	const stickerThickness = 0.008
	const stickerShape = (() => {
		const h = stickerSize / 2
		const r = stickerCorner
		const shape = new Shape()
		shape.moveTo(-h + r, -h)
		shape.lineTo(h - r, -h)
		shape.quadraticCurveTo(h, -h, h, -h + r)
		shape.lineTo(h, h - r)
		shape.quadraticCurveTo(h, h, h - r, h)
		shape.lineTo(-h + r, h)
		shape.quadraticCurveTo(-h, h, -h, h - r)
		shape.lineTo(-h, -h + r)
		shape.quadraticCurveTo(-h, -h, -h + r, -h)
		return shape
	})()
	const stickerGeometry = new ExtrudeGeometry(stickerShape, {
		depth: stickerThickness,
		bevelEnabled: true,
		bevelThickness: 0.002,
		bevelSize: 0.002,
		bevelSegments: 2,
		curveSegments: 6,
	})
	// Sit flat on the cubie's face, which is 0.01 inside the sticker origin.
	stickerGeometry.translate(0, 0, -0.01)

	/**
	 * Hand-applied stickers are never quite identical: each one varies a
	 * touch in shine and shade.
	 */
	const stickerShade = Float32Array.from(
		{ length: stickerCount },
		() => 0.94 + Math.random() * 0.1
	)
	const stickerRoughness = instancedBufferAttribute(
		new InstancedBufferAttribute(
			Float32Array.from(
				{ length: stickerCount },
				() => 0.28 + Math.random() * 0.14
			),
			1
		)
	)

	const stickerGlow = uniform(0.5)
	// Vinyl with a light laminate sheen.
	const stickerMaterial = new MeshPhysicalNodeMaterial({
		metalness: 0,
		clearcoat: 0.4,
		clearcoatRoughness: 0.2,
	})
	stickerMaterial.roughnessNode = stickerRoughness
	/**
	 * How lit each sticker is by the music, kept apart from its color: the
	 * sticker always shows its true color, and the glow adds light on top.
	 */
	const stickerLit = new InstancedBufferAttribute(
		new Float32Array(stickerCount),
		1
	)
	stickerLit.setUsage(DynamicDrawUsage)
	/** A faint glow at rest, so colors stay readable in the dark fog. */
	const stickerRestingGlow = 0.05
	/**
	 * Resting stickers show their color muted, so a flash stands well clear
	 * of them.
	 */
	const stickerRestingShade = 0.6
	/** How bright a music flash, and a hat sparkle, get. */
	const stickerFlashGain = 6.5
	const stickerSparkleGain = 3
	/** How far a full flash runs toward white, so it reads as white-hot. */
	const stickerWhiteHot = 0.45

	{
		const lit = instancedBufferAttribute(stickerLit) as Node<'float'>
		// Glow in the face's full color (the instance color is muted).
		const faceColor = instanceColor.div(stickerRestingShade)
		// Brighter flashes run toward a white-hot core.
		const flashColor = mix(
			faceColor,
			vec3(1, 1, 1),
			clamp(lit.mul(0.12), 0, stickerWhiteHot)
		)
		stickerMaterial.emissiveNode = faceColor
			.mul(stickerRestingGlow)
			.mul(stickerGlow)
			.add(flashColor.mul(lit))
	}

	const stickers = new InstancedMesh(
		stickerGeometry,
		stickerMaterial,
		stickerCount
	)
	stickers.frustumCulled = false

	// Create instanceColor before the material compiles.
	for (let i = 0; i < stickerCount; i += 1) {
		stickers.setColorAt(i, faceColors[stickerFace[i]])
	}

	// ---- Falling ----

	// The cube never moves: the fog, lights and dust rise past it instead, so
	// the fall can go on forever.

	// Dust: soft, grayish-white specks. They rise entirely in
	// the shader, wrapping through a box around the cube.
	const moteCount = 250
	const moteBox = new Vector3(26, 28, 26)
	const moteHalfHeight = moteBox.y / 2

	const moteBase = new Float32Array(moteCount * 3)
	const moteSize = new Float32Array(moteCount)
	const moteShade = new Float32Array(moteCount)
	/** Per-speck wander phases, one per axis. */
	const motePhase = new Float32Array(moteCount * 3)
	/** Per-speck wander speed. */
	const moteFlutter = new Float32Array(moteCount)
	/**
	 * Per-speck rise rate, in twentieths from 0.8 to 1.2. Over moteRiseWrap
	 * every speck rises a whole number of box heights, so the wrap is seamless.
	 */
	const moteRate = new Float32Array(moteCount)
	const moteRiseWrap = moteBox.y * 20
	for (let i = 0; i < moteCount; i += 1) {
		let x: number
		let z: number
		// Keep them out of the cube itself.
		do {
			x = (Math.random() - 0.5) * moteBox.x
			z = (Math.random() - 0.5) * moteBox.z
		} while (Math.hypot(x, z) < 2.5)
		moteBase[i * 3] = x
		moteBase[i * 3 + 1] = (Math.random() - 0.5) * moteBox.y
		moteBase[i * 3 + 2] = z
		moteSize[i] = 0.05 + Math.random() * 0.1
		moteShade[i] = 0.55 + Math.random() * 0.45
		for (let axis = 0; axis < 3; axis += 1) {
			motePhase[i * 3 + axis] = Math.random() * Math.PI * 2
		}
		moteFlutter[i] = 0.6 + Math.random() * 0.8
		moteRate[i] = (16 + Math.floor(Math.random() * 9)) / 20
	}

	/** How far the dust has risen, wrapped to moteRiseWrap. */
	const moteRise = uniform(0)

	const moteBaseNode = instancedBufferAttribute<'vec3'>(
		new InstancedBufferAttribute(moteBase, 3),
		'vec3'
	)
	const motePhaseNode = instancedBufferAttribute<'vec3'>(
		new InstancedBufferAttribute(motePhase, 3),
		'vec3'
	)
	const moteFlutterNode = instancedBufferAttribute<'float'>(
		new InstancedBufferAttribute(moteFlutter, 1),
		'float'
	)
	const moteRateNode = instancedBufferAttribute<'float'>(
		new InstancedBufferAttribute(moteRate, 1),
		'float'
	)

	// Each speck wanders on its own: three sines per axis at frequencies that
	// never line up, so the drift looks random rather than a sway.
	const moteTime = time.mul(moteFlutterNode)
	const wander = (phase: Node<'float'>, f1: number, f2: number, f3: number) =>
		moteTime
			.mul(f1)
			.add(phase)
			.sin()
			.add(moteTime.mul(f2).add(phase.mul(1.7)).sin().mul(0.6))
			.add(moteTime.mul(f3).add(phase.mul(2.3)).sin().mul(0.3))

	const moteCenter = vec3(
		moteBaseNode.x.add(wander(motePhaseNode.x, 0.31, 0.73, 1.93).mul(0.35)),
		moteBaseNode.y
			.add(moteRise.mul(moteRateNode))
			.add(wander(motePhaseNode.y, 0.27, 0.61, 1.71).mul(0.25))
			.add(moteHalfHeight)
			.mod(moteBox.y)
			.sub(moteHalfHeight),
		moteBaseNode.z.add(wander(motePhaseNode.z, 0.23, 0.89, 2.11).mul(0.35))
	)

	const moteMaterial = new SpriteNodeMaterial({
		transparent: true,
		depthWrite: false,
		blending: AdditiveBlending,
	})
	moteMaterial.positionNode = moteCenter
	moteMaterial.scaleNode = instancedBufferAttribute<'float'>(
		new InstancedBufferAttribute(moteSize, 1),
		'float'
	)
	// Grayish white, each a slightly different shade, a touch cool.
	const moteShadeNode = instancedBufferAttribute<'float'>(
		new InstancedBufferAttribute(moteShade, 1),
		'float'
	)
	moteMaterial.colorNode = vec4(vec3(0.92, 0.95, 1).mul(moteShadeNode), 1)

	// A soft round falloff, faded near the camera and at the top and bottom
	// of the box, so neither a passing speck nor the wrap is ever seen.
	const softDot = smoothstep(0, 0.5, uv().distance(vec2(0.5)))
		.oneMinus()
		.pow(2)
	const nearFade = smoothstep(1.5, 5, cameraPosition.distance(moteCenter))
	const edgeFade = smoothstep(
		moteHalfHeight - 4,
		moteHalfHeight,
		moteCenter.y.abs()
	).oneMinus()
	moteMaterial.opacityNode = softDot.mul(nearFade).mul(edgeFade).mul(0.6)

	const motes = new Sprite(moteMaterial)
	motes.count = moteCount
	motes.frustumCulled = false

	/** The whole cube's tumble as it falls. */
	const tumble = new Quaternion()
	const cubeRoot = new Matrix4()
	const tumbleAxis = new Vector3()
	const tumbleStep = new Quaternion()
	let tumbleTime = 0
	/** Tumble speed (radians per second) at the resting fall speed. */
	const tumbleSpeed = 0.9
	/** Extra spin a kick adds for a moment. */
	const tumbleKick = 0.6
	/** How far the lights have risen, wrapped to lightSpan. */
	let lightTravel = 0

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
	let sinceTurn = 0
	let sinceKick = 0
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

		const double = Math.random() < 0.1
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

	/** Eases in and out, with a small overshoot as it settles. */
	const easeTurn = (t: number) => {
		const c1 = 0.6
		const c2 = c1 * 1.525
		return t < 0.5
			? ((2 * t) ** 2 * ((c2 + 1) * 2 * t - c2)) / 2
			: ((2 * t - 2) ** 2 * ((c2 + 1) * (t * 2 - 2) + c2) + 2) / 2
	}

	// ---- Post-processing ----

	const postProcessing = new RenderPipeline(renderer)

	$effect(() => {
		postProcessing.renderer.setSize($size.width, $size.height)
	})

	const volumetricLightingIntensity = uniform(1)
	/** How bright the fog is at rest, and how much it swells with the music. */
	const fogBase = 0.5
	const fogSwell = 0.25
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
		// Half resolution: the finer, rising fog shows pixels at a quarter.
		volumetricPass.setResolutionScale(0.5)

		const blurredVolumetricPass = gaussianBlur(volumetricPass, uniform(1))

		// Only lit stickers clear the threshold, so resting ones don't bloom.
		const bloomPass = bloom(sceneColor, 1, 0.4, 0.75)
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

	/** Eases `current` toward `target`; higher `rate` follows faster. */
	const follow = (current: number, target: number, rate: number, dt: number) =>
		current + (target - current) * (1 - Math.exp(-rate * dt))

	// Smoothed audio, so nothing jumps frame to frame.
	let spread = 1
	let glow = 0
	let orbitSpeed = 0.06
	/** How far the camera circles from the cube. */
	const orbitRadius = 12
	let fallSpeed = 3
	const lightLevels = [0, 0, 0]

	/** Shortest gap between turns, so they don't come on every kick. */
	const minTurnGap = 1.2
	/** Chance a kick turns the cube: soft kicks, and the hardest. */
	const softKickChance = 0.35
	const hardKickChance = 0.85
	/** Turn length, quick enough to land with its beat; shorter when loud. */
	const turnDurationQuiet = 0.45
	const turnDurationLoud = 0.3
	/** With no kicks for this long, the cube turns on its own now and then. */
	const idleAfter = 3

	useTask((dt) => {
		const energy = analyser.energyCurve
		const kick = analyser.kick

		// Fall: a steady drift that picks up a little with the music.
		fallSpeed = follow(fallSpeed, 3 + energy * 2, 0.5, dt)
		// The fog's noise layers repeat every 4, 8 and 16 units, so wrapping
		// at 16 is seamless and keeps the shader's floats small.
		fallOffset.value = (fallOffset.value + fallSpeed * dt) % 16
		lightTravel = (lightTravel + fallSpeed * dt) % lightSpan
		moteRise.value = (moteRise.value + fallSpeed * dt) % moteRiseWrap

		// Tumble like something falling: spin about an axis that slowly
		// wanders, so it never settles into one neat rotation, faster as the
		// fall speeds up and with a jolt on each kick.
		tumbleTime += dt
		tumbleAxis
			.set(
				Math.sin(tumbleTime * 0.23) + 0.6,
				Math.cos(tumbleTime * 0.17) + 0.9,
				Math.sin(tumbleTime * 0.31 + 1) * 0.7
			)
			.normalize()
		const spin = tumbleSpeed * (fallSpeed / 3) + kick * tumbleKick
		tumble.premultiply(tumbleStep.setFromAxisAngle(tumbleAxis, spin * dt))
		cubeRoot.makeRotationFromQuaternion(tumble)

		// Turns start right on a kick, never late: a kick mid-turn or too
		// soon after one is skipped, and the rest only turn the cube some of
		// the time, harder kicks more often. With no kicks at all, an idle
		// turn now and then keeps the cube solving itself in the quiet.
		sinceTurn += dt
		sinceKick += dt
		const free = !turn && sinceTurn >= minTurnGap

		if (analyser.kickOnset) {
			sinceKick = 0
			// The envelope jumps to about 0.6..1 on a hit, by how hard it was.
			const strength = Math.min(1, Math.max(0, (kick - 0.6) / 0.4))
			const chance =
				softKickChance + (hardKickChance - softKickChance) * strength
			if (free && Math.random() < chance) {
				startTurn(
					turnDurationQuiet + (turnDurationLoud - turnDurationQuiet) * energy
				)
			}
		} else if (free && sinceKick > idleAfter && sinceTurn > idleAfter) {
			startTurn(0.9)
		}

		let lift = 0
		if (turn) {
			turn.t = Math.min(1, turn.t + dt / turn.duration)
			turnRotation.makeRotationAxis(
				axes[turn.axis],
				turn.angle * easeTurn(turn.t)
			)
			// Outer layers pull out a little as they turn.
			lift = turn.layer * Math.sin(Math.PI * turn.t) * 0.08

			if (turn.t >= 1) {
				finishTurn(turn)
				turn = undefined
				lift = 0
			}
		}

		// The cube breathes with the bass.
		spread = follow(
			spread,
			1 + analyser.sampleHz(70) * 0.18 + kick * 0.06,
			6,
			dt
		)

		for (let i = 0; i < cubieCount; i += 1) {
			const world = cubieWorld[i].copy(cubieBase[i])
			if (turn && turning[i]) world.premultiply(turnRotation)

			const e = world.elements
			e[12] *= spread
			e[13] *= spread
			e[14] *= spread
			if (turn && turning[i]) e[12 + turn.axis] += lift
			world.premultiply(cubeRoot)

			cubies.setMatrixAt(i, world)
		}
		cubies.instanceMatrix.needsUpdate = true

		// Stickers: each lights with its own frequency, on a drifting palette,
		// and the odd hat makes one shimmer.
		hue = (hue + dt * 0.01) % 1
		updatePalette()

		if (analyser.hatOnset && Math.random() < 0.6) {
			stickerFlash[Math.floor(Math.random() * stickerCount)] = 1
		}

		const flashDecay = Math.exp(-dt * 2.5)
		for (let i = 0; i < stickerCount; i += 1) {
			stickerMatrix.multiplyMatrices(
				cubieWorld[stickerOwner[i]],
				stickerLocal[i]
			)
			stickers.setMatrixAt(i, stickerMatrix)

			// Average a small band around the sticker's frequency, which is
			// steadier than one exact frequency.
			const hz = stickerHz[i]
			const band =
				(analyser.sampleHz(hz / stickerBandSpread) +
					analyser.sampleHz(hz) +
					analyser.sampleHz(hz * stickerBandSpread)) /
				3

			// How far the band just jumped above where it's been lately,
			// against this sticker's biggest recent jump.
			const jump = Math.max(0, band - stickerAverage[i])
			stickerAverage[i] = follow(
				stickerAverage[i],
				band,
				stickerAverageRate,
				dt
			)
			stickerPeak[i] = Math.max(
				jump,
				stickerPeak[i] * Math.exp(-dt / stickerPeakDecay),
				stickerPeakFloor
			)
			const target = Math.max(0, (jump / stickerPeak[i] - 0.25) / 0.75)

			// Flash up on a jump, then fade out.
			stickerLevel[i] =
				target > stickerLevel[i]
					? follow(stickerLevel[i], target, 20, dt)
					: follow(stickerLevel[i], 0, stickerFade, dt)

			stickerFlash[i] *= flashDecay
			// The sticker's true color, and separately how lit it is.
			stickerColor
				.copy(faceColors[stickerFace[i]])
				.multiplyScalar(stickerShade[i] * stickerRestingShade)
			stickers.setColorAt(i, stickerColor)
			stickerLit.array[i] =
				stickerLevel[i] * stickerFlashGain +
				stickerFlash[i] * stickerSparkleGain
		}
		stickers.instanceMatrix.needsUpdate = true
		if (stickers.instanceColor) stickers.instanceColor.needsUpdate = true
		stickerLit.needsUpdate = true

		glow = follow(glow, energy * 0.6 + kick * 0.4, 3, dt)
		stickerGlow.value = 0.5 + glow * 0.3
		bloomStrength.value = 0.55 + glow * 0.3

		// Lights: bass, mids and highs, in three of the face colors. They're
		// spaced around the cube and up the span, and fade in at the bottom
		// and out at the top so the wrap is never seen.
		const { bands } = analyser
		const levels = [bands.bass, bands.mid, bands.treble]
		for (const [i, light] of areaLights.entries()) {
			const height = (lightTravel + (i / 3) * lightSpan) % lightSpan
			const y = height - lightSpan / 2
			const angle = (i / 3) * Math.PI * 2
			light.position.set(
				Math.cos(angle) * lightRadius,
				y,
				Math.sin(angle) * lightRadius
			)
			light.lookAt(0, y, 0)

			const fade = Math.sqrt(Math.sin((Math.PI * height) / lightSpan))
			lightLevels[i] = follow(lightLevels[i], levels[i], 2, dt)
			light.color.copy(faceColors[i * 2])
			light.intensity = (6 + lightLevels[i] * 10) * fade
		}
		// Fog brightness: kept subtle, swelling a little with the music.
		volumetricLightingIntensity.value = fogBase + glow * fogSwell

		// A slow orbit that picks up a little with the music.
		orbitSpeed = follow(orbitSpeed, 0.06 + energy * 0.1, 0.5, dt)
		orbit += dt * orbitSpeed
		camera.current.position.set(
			Math.sin(orbit) * orbitRadius,
			1.5 + Math.sin(orbit * 0.37) * 2.5,
			Math.cos(orbit) * orbitRadius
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
<T is={motes} />

{#each areaLights as light (light.id)}
	<T is={light} />
{/each}

<T is={volumetricMesh} />
