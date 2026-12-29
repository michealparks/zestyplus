<script lang="ts">
	import { T, useTask, useThrelte } from '@threlte/core/webgpu'
	import {
		BoidsController,
		ControlHelper,
		BoidsWorkerPlanner,
	} from '$lib/boids'
	import {
		InstancedMesh,
		Object3D,
		Matrix4,
		Vector3,
		Quaternion,
		Color,
		RenderPipeline,
		MeshStandardNodeMaterial,
	} from 'three/webgpu'
	import { pass, mrt, output, emissive, uniform } from 'three/tsl'
	import { bloom } from 'three/addons/tsl/display/BloomNode.js'
	import { OrbitControls } from '@threlte/extras/webgpu'
	import { hueShift, useAnalyser } from '$lib'

	const analyser = useAnalyser()

	let iterateRequested = false

	// create a boids controller with the given boundary [2000, 600, 2000]
	// subdivide the world in to 10*10*10 cubes by passing subDivisionCount as 10
	// this will reduce the time spent for finding nearby entities
	const boidsController = new BoidsController(2000, 1000, 2000, 10)
	boidsController.aligmentWeight = 4
	boidsController.maxEntitySpeed = 3

	const flockEntityCount = 2000
	const obstacleEntityCount = 100

	// create worker planner to run the simulation in WebWorker thread.
	// keep the default worker count as 4
	const workerPlanner = new BoidsWorkerPlanner(boidsController, () => {
		iterateRequested = false
	})
	workerPlanner.init()

	const controlHelper = new ControlHelper(boidsController, workerPlanner)
	// controlHelper.addDebugControls()

	// add initial entities for an interesting view
	controlHelper.addBoids(flockEntityCount)
	controlHelper.addObstacles(obstacleEntityCount)

	useTask(() => {
		// if the iterate is not requested, make a new iteration request
		if (!iterateRequested) {
			workerPlanner.requestIterate()
			iterateRequested = true
		}
	})

	const boidMesh = new InstancedMesh(undefined, undefined, 5000)
	const obstacleMesh = new InstancedMesh(undefined, undefined, 1000)

	const boundary = boidsController.getBoundary()

	const color = new Color()
	const object = new Object3D()
	const matrix = new Matrix4()
	const position = new Vector3()
	const quaternion = new Quaternion()
	const scale = new Vector3(1, 1, 1)

	let ballIndex = 0

	const sphereMaterial = new MeshStandardNodeMaterial()
	const boidsMaterial = new MeshStandardNodeMaterial()

	useTask(() => {
		const entities = boidsController.getFlockEntities()

		for (let i = 0, l = entities.length; i < l; i += 1) {
			const { x, y, z, vx, vy, vz, localVelocity } = entities[i]

			boidMesh.getMatrixAt(i, matrix)
			matrix.decompose(position, quaternion, scale)

			// apply asymptotic smoothing
			position.x = 0.9 * position.x + 0.1 * x
			position.y = 0.9 * position.y + 0.1 * y
			position.z = 0.9 * position.z + 0.1 * z
			localVelocity.x = 0.9 * localVelocity.x + 0.1 * vx
			localVelocity.y = 0.9 * localVelocity.y + 0.1 * vy
			localVelocity.z = 0.9 * localVelocity.z + 0.1 * vz

			object.position.copy(position)
			object.lookAt(
				position.x + localVelocity.x,
				position.y + localVelocity.y,
				position.z + localVelocity.z
			)
			matrix.compose(position, object.quaternion, scale)

			boidMesh.setMatrixAt(i, matrix)
		}

		boidMesh.instanceMatrix.needsUpdate = true

		const obstacles = boidsController.getObstacleEntities()

		if (analyser.onsetStrength > 0) {
			color.setHSL(Math.random(), 0.8, 0.5)
			obstacleMesh.setColorAt(ballIndex, color)
			ballIndex += 1
			ballIndex %= obstacles.length

			if (obstacleMesh.instanceColor) {
				obstacleMesh.instanceColor.needsUpdate = true
			}
		}
	})

	$effect(() => {
		const obstacles = boidsController.getObstacleEntities()
		for (let i = 0, l = obstacles.length; i < l; i += 1) {
			const { x, y, z } = obstacles[i]
			obstacleMesh.getMatrixAt(i, matrix)
			matrix.decompose(position, quaternion, scale)
			position.set(x, y, z)
			matrix.compose(position, quaternion, scale)
			obstacleMesh.setMatrixAt(i, matrix)
			obstacleMesh.setColorAt(i, hueShift(color, i / 2000))
		}
		obstacleMesh.instanceMatrix.needsUpdate = true
		if (obstacleMesh.instanceColor) {
			obstacleMesh.instanceColor.needsUpdate = true
		}
	})

	const { scene, camera, renderer, autoRender, renderStage, size } =
		useThrelte()

	// Disable the default render task synchronously, before the first frame.
	// If the scene is ever rendered directly (outside the MRT scene pass), the
	// materials' bloomIntensity-only mrtNode produces an empty WGSL OutputType.
	autoRender.set(false)
	$effect(() => () => autoRender.set(true))

	const postProcessing = new RenderPipeline(renderer)

	$effect(() => {
		postProcessing.renderer.setSize($size.width, $size.height)
	})

	$effect(() => {
		const scenePass = pass(scene, $camera)
		scenePass.setMRT(
			mrt({
				output,
				emissive,
			})
		)
		const bloomIntensity = Math.random() > 0.5 ? 1 : 0

		sphereMaterial.mrtNode = mrt({
			bloomIntensity: uniform(bloomIntensity),
		})

		boidsMaterial.mrtNode = mrt({
			bloomIntensity: uniform(0),
		})

		const outputPass = scenePass.getTextureNode().toInspector('Color')
		const bloomIntensityPass = scenePass
			.getTextureNode('bloomIntensity')
			.toInspector('Bloom Intensity')
		const bloomPass = bloom(outputPass.mul(bloomIntensityPass))

		postProcessing.outputNode = outputPass.add(bloomPass)
	})

	useTask(
		() => {
			postProcessing.render()
		},
		{ stage: renderStage }
	)
</script>

<T.PerspectiveCamera
	makeDefault
	fov={70}
	position.z={-10}
	near={0.1}
	far={5000}
	oncreate={(ref) => ref.lookAt(0, 0, 0)}
>
	<OrbitControls
		autoRotate
		autoRotateSpeed={1}
		enablePan={false}
		enableRotate={false}
		enableZoom={false}
	/>
</T.PerspectiveCamera>

<T
	is={boidMesh}
	frustumCulled={false}
	position={[-boundary[0] / 2, -boundary[1] / 2, -boundary[2] / 2]}
>
	<T.ConeGeometry
		args={[2, 5]}
		oncreate={(ref) => {
			ref.rotateX(Math.PI / 2)
		}}
	/>
	<T is={boidsMaterial} />
</T>

<T.DirectionalLight
	position={[10, 10, 10]}
	intensity={1}
/>
<T.AmbientLight intensity={2} />

<T
	is={obstacleMesh}
	frustumCulled={false}
	position={[-boundary[0] / 2, -boundary[1] / 2, -boundary[2] / 2]}
>
	<T.SphereGeometry args={[20]} />
	<T
		is={sphereMaterial}
		roughness={0.1}
	/>
</T>

<!-- <T.LineSegments args={[]}>
	<T.EdgesGeometry args={[new BoxGeometry(...boundary)]} />
</T.LineSegments> -->
