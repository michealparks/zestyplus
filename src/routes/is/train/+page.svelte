<script lang="ts">
	import {
		usePostProcessing,
		usePostProcessingOptions,
	} from '#lib/hooks/postprocessing.svelte.js'
	import { T, useTask, useThrelte } from '@threlte/core/webgpu'
	import { useDraco, useGltf, useSuspense } from '@threlte/extras/webgpu'
	import {
		Group,
		Fog,
		RectAreaLightNode,
		Object3D,
		Euler,
		Matrix4,
		Quaternion,
		Vector3,
		NoToneMapping,
	} from 'three/webgpu'
	import {
		emissive,
		mix,
		mrt,
		normalView,
		output,
		pass,
		uniform,
	} from 'three/tsl'
	import { ao } from 'three/addons/tsl/display/GTAONode.js'
	import { bloom } from 'three/addons/tsl/display/BloomNode.js'
	import { RectAreaLightHelper } from 'three/addons/helpers/RectAreaLightHelper.js'
	import { RectAreaLightTexturesLib } from 'three/addons/lights/RectAreaLightTexturesLib.js'
	import { useAnalyser } from '#lib'
	import CameraRig from './CameraRig.svelte'
	import Stars from './stars.svelte'
	import {
		addTrackside,
		carWindow,
		contactWireHeight,
		createWire,
		dressTrack,
		dressTrain,
		groundMaterial,
		headWindow,
		messengerWireHeight,
		moonPosition,
		trackLength,
	} from './materials'
	import { paletteDither } from './palette'

	RectAreaLightNode.setLTC(RectAreaLightTexturesLib.init())

	let debug = false

	const analyser = useAnalyser()
	const { scene, toneMapping } = useThrelte()

	// The palette pass does its own tone mapping, and its flat colours don't
	// want grain on top.
	$effect(() => {
		const previous = toneMapping.current
		toneMapping.set(NoToneMapping)
		return () => toneMapping.set(previous)
	})
	usePostProcessingOptions({ grain: 0 })

	/** How dark the contact shadows get, from 0 (none) to 1. */
	const occlusionStrength = 0.8

	// Bloom on the glowing windows, and contact shadows where things meet.
	usePostProcessing(({ scene, camera }) => {
		const scenePass = pass(scene, camera)
		scenePass.setMRT(mrt({ output, emissive, normal: normalView }))

		const sceneColor = scenePass.getTextureNode('output')
		const glow = scenePass.getTextureNode('emissive')

		const aoPass = ao(
			scenePass.getTextureNode('depth'),
			scenePass.getTextureNode('normal'),
			camera
		)
		aoPass.resolutionScale = 0.5
		aoPass.radius.value = 0.5
		const occlusion = aoPass.getTextureNode().r

		// Tight, so the warm colours stay near the windows.
		const bloomPass = bloom(glow, 0.9, 0.25, 0)

		return {
			output: paletteDither(
				sceneColor.mul(mix(1, occlusion, occlusionStrength)).add(bloomPass)
			),
			dispose: [aoPass, bloomPass, scenePass],
		}
	})

	const fogFar = 150
	/**
	 * Nothing past the fog can be seen, so don't draw it: without this, the
	 * hundreds of trees strung out behind the train are all drawn.
	 */
	const cameraFar = 250

	$effect(() => {
		scene.fog = new Fog('black')
		// Close enough that the tail of the train and the far track fade out.
		scene.fog.near = 40
		scene.fog.far = fogFar
		return () => (scene.fog = null)
	})

	const trainRoot = new Group()
	/** The cars, which sway together rather than each on its own. */
	const trainBody = new Group()
	const spotLightTarget = new Group()
	const directionalLightTarget = new Group()
	/**
	 * Carries the moon, whose shadows only reach so far, along the train to
	 * wherever the camera is looking.
	 */
	const moonFocus = new Group()

	const suspend = useSuspense()
	const dracoLoader = useDraco('/draco/')
	const trainHeadGLTF = suspend(
		useGltf('/glb/HighSpeed_Front.glb', { dracoLoader })
	)
	const trainCarGLTF = suspend(
		useGltf('/glb/HighSpeed_Wagon.glb', { dracoLoader })
	)
	const trackGLTF = suspend(
		useGltf('/glb/RailwayTrack_Straight.glb', { dracoLoader })
	)
	const tree1GLTF = suspend(useGltf('/glb/Tree_1.glb', { dracoLoader }))

	const trainHead = $derived($trainHeadGLTF?.scene)
	const trainCar = $derived($trainCarGLTF?.scene)
	const track = $derived($trackGLTF?.scene)
	const tree1 = $derived($tree1GLTF?.scene)

	const numTracks = 15
	const numCars = 7
	const numTrees = 200

	const tracks = $derived(
		track
			? Array.from({ length: numTracks }).map(() => track.clone())
			: undefined
	)
	const trainCars = $derived(
		trainCar
			? Array.from({ length: numCars }).map(() => trainCar.clone())
			: undefined
	)

	/** How brightly each car's windows glow; the head is first. */
	const windowGlow = Array.from({ length: numCars + 1 }, () => uniform(0))
	const trees1 = $derived(
		tree1
			? Array.from({ length: numTrees }).map(() => tree1.clone())
			: undefined
	)

	let currentIndex = 0
	let currentPosition = -trackLength

	let treeCurrentIndex = 0
	let treeCurrentPosition = -32

	const setCastShadow = (obj: Object3D) => {
		obj.castShadow = true
		obj.receiveShadow = true
	}

	const backSideChance = 1 / 3

	const placeTree = (tree: Object3D, x: number) => {
		tree.position.x = x

		// Back side = mostly out of camera (positive z)
		// Camera-facing side = in front of camera (negative z)
		const isBackSide = Math.random() < backSideChance

		if (isBackSide) {
			// 👈 other side of the track (behind it, mostly off-camera)
			// small band close to the track
			const minDist = 5
			const maxDist = 20
			const dist = minDist + Math.random() * (maxDist - minDist)
			tree.position.z = dist // +z = back side
		} else {
			// 👈 camera side: keep them more spread out & further out
			const minDist = 20
			const maxDist = 90
			const dist = minDist + Math.random() * (maxDist - minDist)
			tree.position.z = -dist // -z = toward camera
		}

		shapeTree(tree)
	}

	const randomBetween = (min: number, max: number) =>
		min + Math.random() * (max - min)

	const treeEuler = new Euler()
	const treeQuaternion = new Quaternion()
	const treeScale = new Vector3()
	const treeShear = new Matrix4()

	/**
	 * Gives each tree its own shape without copying the shared geometry: a
	 * size that's mostly modest with the odd big one, its own height and
	 * girth, a slight lean, and a shear that pushes the crown off-centre from
	 * the trunk's base.
	 */
	const shapeTree = (tree: Object3D) => {
		const size = 0.6 + Math.pow(Math.random(), 1.5) * 0.9
		treeScale.set(
			size * randomBetween(0.8, 1.2),
			size * randomBetween(0.8, 1.4),
			size * randomBetween(0.8, 1.2)
		)

		treeEuler.set(
			randomBetween(-0.08, 0.08),
			Math.random() * Math.PI * 2,
			randomBetween(-0.08, 0.08)
		)
		treeQuaternion.setFromEuler(treeEuler)

		// Shift x and z in proportion to height, so the trunk bends one way.
		treeShear.makeShear(
			0,
			0,
			randomBetween(-0.25, 0.25),
			randomBetween(-0.25, 0.25),
			0,
			0
		)

		// Trees don't move once placed, so set their matrix directly.
		tree.matrixAutoUpdate = false
		tree.matrix
			.compose(tree.position, treeQuaternion, treeScale)
			.multiply(treeShear)
		tree.matrixWorldNeedsUpdate = true
	}

	$effect(() => {
		if (trainHead) {
			dressTrain(trainHead, windowGlow[0], headWindow)
			trainHead.traverse(setCastShadow)
		}
	})

	const carSpacing = 11.5

	$effect(() => {
		if (trainCars) {
			trainCars.forEach((car, index) => {
				car.position.x = (index + 1) * carSpacing
				dressTrain(car, windowGlow[index + 1], carWindow)
				car.traverse(setCastShadow)
			})
		}
	})

	/** Moves a track piece, showing its mast on every other piece. */
	const placeTrack = (track: Object3D, x: number) => {
		track.position.x = x
		const mast = track.userData.mast as Object3D | undefined
		if (mast) {
			mast.visible = Math.abs(Math.round(x / trackLength)) % 2 === 0
		}
	}

	$effect(() => {
		if (tracks) {
			let i = -trackLength
			for (const track of tracks) {
				dressTrack(track)
				track.traverse(setCastShadow)
				track.userData.mast ??= addTrackside(track)

				placeTrack(track, i)
				i += trackLength
			}

			currentIndex = tracks.length
			currentPosition = -trackLength
		}
	})

	$effect(() => {
		if (trees1) {
			let i = -32

			for (const tree of trees1) {
				placeTree(tree, i)
				i += 18

				tree.traverse(setCastShadow)
			}

			treeCurrentIndex = trees1.length
			treeCurrentPosition = -32
		}
	})

	/**
	 * How far ahead of the train the track and trees are laid: far enough that
	 * the fog hides them appearing.
	 */
	const lookahead = 130
	const trainSpeed = 50

	let elapsed = 0

	useTask((dt) => {
		trainRoot.position.x -= dt * trainSpeed

		// A slow shared roll and a fine rumble, instead of each car floating.
		elapsed += dt
		trainBody.rotation.x =
			Math.sin(elapsed * 1.7) * 0.005 + Math.sin(elapsed * 4.3) * 0.0015
		trainBody.position.y = railTop + Math.sin(elapsed * 23) * 0.002
	})

	/** Height of the rail tops, which the wheels sit on. */
	const railTop = 0.07

	useTask(() => {
		if (!tracks) {
			return
		}

		const { x } = trainRoot.position

		while (x < currentPosition + lookahead) {
			currentIndex -= 1
			currentPosition -= trackLength

			placeTrack(tracks[currentIndex], currentPosition)

			if (currentIndex === 0) {
				currentIndex = tracks.length
			}
		}
	})

	useTask(() => {
		if (!trees1) return

		const { x } = trainRoot.position

		while (x < treeCurrentPosition + lookahead) {
			treeCurrentIndex -= 1
			treeCurrentPosition -= 18

			const tree = trees1[treeCurrentIndex]

			// 👇 reuse the same placement logic as initialization
			placeTree(tree, treeCurrentPosition)

			if (treeCurrentIndex === 0) {
				treeCurrentIndex = trees1.length
			}
		}
	})

	const loudness = $state(
		Array.from({ length: numCars + 1 }).fill(0) as number[]
	)

	// Each car's window follows its own band, log-spaced from bass at the front
	// to treble at the back.
	const windowLowHz = 60
	const windowHighHz = 8000
	const windowHz = loudness.map(
		(_, i) =>
			windowLowHz *
			Math.pow(windowHighHz / windowLowHz, i / (loudness.length - 1))
	)

	/** How brightly the windows glow in silence, and at full volume. */
	const glowFloor = 0.15
	const glowRange = 2.5

	useTask(() => {
		for (let i = 0, l = loudness.length; i < l; i += 1) {
			loudness[i] = analyser.sampleHz(windowHz[i])
			windowGlow[i].value = glowFloor + glowRange * loudness[i]
		}
	})

	/** Window light at full volume: the windows are the scene's main light. */
	const windowIntensity = 250

	/** Centre and length of each car's window band, along the train. */
	const windowSpans = loudness.map((_, index) => {
		const { min, max } = index === 0 ? headWindow : carWindow
		return { x: index * carSpacing + (min + max) / 2, width: max - min }
	})

	/**
	 * Area lights are expensive per pixel, so each one covers a pair of cars
	 * and follows the average of their bands. The glass still glows per car.
	 */
	const lightSpans = Array.from(
		{ length: Math.ceil(windowSpans.length / 2) },
		(_, i) => {
			const first = i * 2
			const last = Math.min(first + 1, windowSpans.length - 1)
			const start = windowSpans[first].x - windowSpans[first].width / 2
			const end = windowSpans[last].x + windowSpans[last].width / 2
			return { first, last, x: (start + end) / 2, width: end - start }
		}
	)

	/** Height of the middle of the windows, and their height. */
	const windowY = railTop + 1.11
	const windowHeight = 0.4

	/** The wires run from ahead of the train to past its tail. */
	const wireStart = -lookahead
	const wireLength = 280
	const wires = [
		{ y: contactWireHeight, radius: 0.012 },
		{ y: messengerWireHeight, radius: 0.016 },
	].map(({ y, radius }) => ({ y, mesh: createWire(radius, wireLength) }))
	// The wires share one module-level material, kept for the next visit;
	// only their geometry is per visit.
	$effect(() => () => {
		for (const wire of wires) wire.mesh.geometry.dispose()
	})
</script>

<T is={trainRoot}>
	<T.Mesh
		position={[0, -0.2, 0]}
		receiveShadow
		material={groundMaterial}
	>
		<T.CylinderGeometry args={[900, 900, 0.1]} />
	</T.Mesh>

	<Stars />

	<!-- Overhead wires. They move with the train, but look the same anywhere. -->
	{#each wires as wire (wire.y)}
		<T
			is={wire.mesh}
			position={[wireStart + wireLength / 2, wire.y, 0]}
		/>
	{/each}

	<!-- Each window shines out of the train, onto the ground and trees. -->
	{#each lightSpans as span, index (index)}
		<T.RectAreaLight
			width={span.width}
			height={windowHeight}
			color="#FFC46B"
			intensity={windowIntensity *
				(loudness[span.first] + loudness[span.last]) *
				0.5}
			position={[span.x, windowY, 1.02]}
			oncreate={(ref) => {
				ref.lookAt(span.x, windowY - 0.6, 4)
			}}
		>
			{#snippet children({ ref })}
				{#if debug}
					<T
						is={RectAreaLightHelper}
						args={[ref]}
					/>
				{/if}
			{/snippet}
		</T.RectAreaLight>
	{/each}

	<!-- Low fill and a soft moon, so the windows do most of the lighting. -->
	<T.AmbientLight intensity={0.08} />

	<T is={moonFocus}>
		<T
			is={directionalLightTarget}
			position={[0, 1, 0]}
		/>
		<T.DirectionalLight
			intensity={0.6}
			castShadow
			color="#C8D2F0"
			position={moonPosition.toArray()}
			shadow.camera.left={-50}
			shadow.camera.right={50}
			shadow.camera.top={50}
			shadow.camera.bottom={-50}
			shadow.mapSize.width={4096}
			shadow.mapSize.height={4096}
			shadow.bias={-0.0005}
			shadow.normalBias={0.03}
			target={directionalLightTarget}
		>
			{#snippet children({ ref })}
				{#if debug}
					<T.DirectionalLightHelper
						attach={scene}
						args={[ref]}
						oncreate={(helper) => {
							let id = requestAnimationFrame(function frame() {
								id = requestAnimationFrame(frame)
								helper.update()
							})
							return () => cancelAnimationFrame(id)
						}}
					/>

					<T.CameraHelper
						attach={scene}
						args={[ref.shadow.camera]}
					/>
				{/if}
			{/snippet}
		</T.DirectionalLight>
	</T>

	<T
		is={spotLightTarget}
		position={[-20, 1, 0]}
	/>
	<T.SpotLight
		castShadow
		shadow.bias={-0.0005}
		shadow.normalBias={0.02}
		color="#FFD700"
		penumbra={0.9}
		position={[-5, 1, 0]}
		intensity={6}
		angle={Math.PI / 4}
		target={spotLightTarget}
	>
		{#snippet children({ ref })}
			{#if debug}
				<T.SpotLightHelper
					args={[ref]}
					attach={scene}
					oncreate={(helper) => {
						let id = requestAnimationFrame(function frame() {
							id = requestAnimationFrame(frame)
							helper.update()
						})
						return () => cancelAnimationFrame(id)
					}}
				/>
			{/if}
		{/snippet}
	</T.SpotLight>

	<CameraRig
		far={cameraFar}
		trainLength={numCars * carSpacing + carWindow.max}
		focus={moonFocus}
	/>

	<T
		is={trainBody}
		position.y={railTop}
	>
		{#if trainHead}
			<T is={trainHead} />
		{/if}

		{#if trainCars}
			{#each trainCars as trainCar (trainCar.uuid)}
				<T is={trainCar} />
			{/each}
		{/if}
	</T>
</T>

{#if tracks}
	{#each tracks as track (track.uuid)}
		<T is={track} />
	{/each}
{/if}

{#if trees1}
	{#each trees1 as tree (tree.id)}
		<T is={tree} />
	{/each}
{/if}
