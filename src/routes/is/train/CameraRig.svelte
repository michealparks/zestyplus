<script lang="ts">
	import { T, useTask } from '@threlte/core/webgpu'
	import {
		Group,
		MathUtils,
		Matrix4,
		Vector3,
		type Object3D,
		type PerspectiveCamera,
	} from 'three/webgpu'
	import { shuffle } from '#lib/array.js'

	interface Props {
		/** How far the camera can see. */
		far: number
		/** Length of the train behind the nose, which sits at x = 0. */
		trainLength: number
		/** Slid along the train to stay near whatever is being filmed. */
		focus: Object3D
	}

	const { far, trainLength, focus }: Props = $props()

	const { lerp, smootherstep } = MathUtils

	/**
	 * Where the camera is and what it's looking at, relative to the train: the
	 * nose is at x = 0 and the cars stretch out along +x.
	 */
	interface Pose {
		position: Vector3
		target: Vector3
		fov: number
	}

	interface Shot {
		/** Seconds to get there from the resting view, and to come back. */
		arrive: number
		leave: number
		/**
		 * Whether it's outside the trees. If so the camera goes out below their
		 * crowns before it climbs, and comes back down before it comes in.
		 */
		outside: boolean
		/** Writes the pose at `t` seconds since the shot began. */
		pose: (t: number, out: Pose) => void
	}

	const createPose = (): Pose => ({
		position: new Vector3(),
		target: new Vector3(),
		fov: 50,
	})

	/** The resting view. */
	const home: Pose = {
		position: new Vector3(-15, 5, 15),
		target: new Vector3(0, 0, 0),
		fov: 50,
	}

	/** Seconds each view stays up, the resting one included, between moves. */
	const holdSeconds = 20

	/**
	 * Falls back along the train, close enough that the windows are a wall of
	 * light. It starts out looking down the train's whole length and turns as
	 * it goes, to end up looking back along it from the tail.
	 */
	const overtake: Shot = {
		arrive: 6,
		leave: 10,
		outside: false,
		pose(t, out) {
			const along = smootherstep(t, 3, 27)
			const x = lerp(-9, trainLength - 4, along)
			out.position.set(x, 1.5 + Math.sin(t * 0.7) * 0.12, 4)
			out.target.set(x + lerp(9, -9, along), 1.2, 0)
			out.fov = 55
		},
	}

	/** High and wide: the train is a thin glowing line in the dark. */
	const high: Shot = {
		arrive: 9,
		leave: 9,
		outside: true,
		pose(t, out) {
			const along = t / 38
			out.position.set(lerp(-6, 22, along), 28, 38)
			out.target.set(lerp(14, 30, along), 0, 0)
			out.fov = 50
		},
	}

	/** A long lens from beyond the trees, which flash past in front. */
	const throughTrees: Shot = {
		arrive: 8,
		leave: 8,
		outside: true,
		pose(t, out) {
			const along = t / 36
			out.position.set(lerp(-14, 4, along), 3, 38)
			out.target.set(lerp(-2, 22, along), 1.8, 0)
			out.fov = 24
		},
	}

	const shots = [overtake, high, throughTrees]

	/** Shots still to come before they're shuffled again. */
	let upcoming: Shot[] = []
	let lastShot: Shot | undefined

	/** Every shot gets a turn before any repeats, and never twice in a row. */
	const pickShot = () => {
		if (upcoming.length === 0) {
			upcoming = [...shots]
			shuffle(upcoming)
			if (upcoming[0] === lastShot) upcoming.reverse()
		}
		lastShot = upcoming.shift()
		return lastShot
	}

	let shot: Shot | undefined
	let shotTime = 0
	let rest = holdSeconds

	const pose = createPose()

	/** Sways the resting view, turning about the train's nose. */
	const sway = new Group()
	let swayTime = Math.random() * 10_000

	let camera = $state.raw<PerspectiveCamera>()
	const rotation = new Matrix4()

	/** How far into a shot the camera is: 0 at rest, 1 fully there. */
	const blendAt = ({ arrive, leave }: Shot, t: number) =>
		smootherstep(t, 0, arrive) *
		(1 - smootherstep(t, arrive + holdSeconds, arrive + holdSeconds + leave))

	useTask((delta) => {
		if (!camera) return
		const dt = Math.min(delta, 0.1)

		if (shot) {
			shotTime += dt
			if (shotTime >= shot.arrive + holdSeconds + shot.leave) {
				shot = undefined
				rest = holdSeconds
			}
		} else {
			rest -= dt
			if (rest <= 0) {
				shot = pickShot()
				shotTime = 0
			}
		}

		let blend = 0
		if (shot) {
			blend = blendAt(shot, shotTime)
			shot.pose(shotTime, pose)

			// Cubing holds the height back until the camera is most of the way
			// out, and drops it first on the way in.
			const height = shot.outside ? blend ** 3 : blend
			const y = lerp(home.position.y, pose.position.y, height)
			pose.position.lerpVectors(home.position, pose.position, blend).setY(y)
			pose.target.lerpVectors(home.target, pose.target, blend)
			pose.fov = lerp(home.fov, pose.fov, blend)
		} else {
			pose.position.copy(home.position)
			pose.target.copy(home.target)
			pose.fov = home.fov
		}

		camera.position.copy(pose.position)
		// Not `camera.lookAt`, which wants a world position: the train moves.
		rotation.lookAt(pose.position, pose.target, camera.up)
		camera.quaternion.setFromRotationMatrix(rotation)
		if (camera.fov !== pose.fov) {
			camera.fov = pose.fov
			camera.updateProjectionMatrix()
		}

		// Turning about the nose would swing a camera at the tail into the
		// train, so the sway fades out during shots.
		swayTime += dt
		const amount = 1 - blend
		const phase = swayTime / 2
		sway.position.y = Math.sin(phase) * 0.3 * amount
		sway.rotation.set(
			Math.cos(phase) * 0.0375 * amount,
			Math.sin(phase) * 0.0375 * amount,
			Math.sin(phase) * 0.015 * amount
		)

		focus.position.x = pose.target.x
	})
</script>

<T is={sway}>
	<T.PerspectiveCamera
		makeDefault
		{far}
		fov={home.fov}
		position={home.position.toArray()}
		bind:ref={camera}
	/>
</T>
