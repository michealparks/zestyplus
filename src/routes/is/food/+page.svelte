<script lang="ts">
	import {
		Matrix4,
		NeutralToneMapping,
		Quaternion,
		Vector3,
		type BatchedMesh,
	} from 'three'
	import { max, screenUV, uniform, vec2, vec4 } from 'three/tsl'
	import { T, useTask, useThrelte } from '@threlte/core/webgpu'
	import {
		useDraco,
		useGltf,
		useSuspense,
		OrbitControls,
	} from '@threlte/extras/webgpu'
	import { useRapier } from '@threlte/rapier'
	import type { RigidBody as RapierRigidBody } from '@dimforge/rapier3d-compat'
	import { useAnalyser } from '#lib'
	import { shuffle } from '#lib/array.js'
	import { usePostProcessing } from '#lib/hooks/postprocessing.svelte.js'
	import { createCartoonMaterial } from './cartoon'
	import { createFoods, type Food } from './foods'

	// Food court rain. A fixed pool of bodies waits out of sight; the music sets
	// how fast they are dropped in, so quiet passages trickle and loud ones pour.
	// Items that fall out of sight go back into the pool. Rain takes
	// turns with a tornado, explosions from below, and a food fight.

	const analyser = useAnalyser()
	const { toneMapping, size } = useThrelte()

	// The default AgX tone mapping pulls the foods' flat colours toward grey.
	// Neutral keeps them bright and saturated.
	$effect(() => {
		const previous = toneMapping.current
		toneMapping.set(NeutralToneMapping)
		return () => toneMapping.set(previous)
	})
	const { rapier, world, simulationStage, simulationTask } = useRapier()

	// ---- Colour split ----
	// Every few seconds, red and blue pull apart sideways on a kick, then snap
	// back together.
	/** Farthest each colour moves, as a fraction of the window's width. */
	const maxSplit = 0.0045
	/** How fast the colours come back together, per second. */
	const splitDecay = 6
	/** Seconds to skip kicks for after each split, as a random range. */
	const splitGap = [3, 7] as const

	const split = uniform(0)
	let splitAmount = 0
	let splitWait = 0

	useTask((dt) => {
		splitAmount *= Math.exp(-splitDecay * dt)
		splitWait -= dt
		if (analyser.kickOnset && splitWait <= 0) {
			// Squared, so strong kicks stand out from light ones.
			splitAmount = analyser.kick ** 2
			splitWait = splitGap[0] + Math.random() * (splitGap[1] - splitGap[0])
		}
		split.value = splitAmount * maxSplit
	})

	usePostProcessing(({ scenePass }) => {
		const color = scenePass.getTextureNode()
		const offset = vec2(split, 0)
		const left = color.sample(screenUV.sub(offset))
		const middle = color.sample(screenUV)
		const right = color.sample(screenUV.add(offset))
		// The background is transparent: cover wherever any of the three lands,
		// or the shifted colours would be cut off at the food's edges.
		const alpha = max(left.a, middle.a, right.a)
		return { output: vec4(left.r, middle.g, right.b, alpha) }
	})

	// ---- Tuning ----
	// Rates are for a strip `rateWidth` wide, and scale with the window's width
	// so the food is equally dense in any window.
	const rateWidth = 7
	/** Items dropped per second when the music is silent. */
	const minRate = 2
	/** Items dropped per second at full energy. */
	const maxRate = 10
	/** The page opens as if items had already been dropping at this rate. */
	const openingRate = 4
	const spawnY = 10
	/** Height where an item's fall ends, or lower if it's still in view there. */
	const floorY = -15
	const cameraZ = 10
	const fov = 50

	/** Width of the view where the food falls: it drops in all the way across. */
	const spawnWidth = $derived(
		2 *
			cameraZ *
			Math.tan(((fov / 2) * Math.PI) / 180) *
			($size.width / Math.max(1, $size.height))
	)
	const rateScale = $derived(spawnWidth / rateWidth)

	/** Copies of each model in the pool: enough for a wide window at full energy. */
	const copies = 3
	/** The modes. They take turns in a random order, after opening with rain. */
	const modes = ['rain', 'tornado', 'explosions', 'fight'] as const
	type Mode = (typeof modes)[number]
	/** Seconds each mode lasts. */
	const modeSeconds = 15
	/**
	 * Rain is dropped from well above the view, so it starts and stops this many
	 * seconds early to reach the view, and leave it, as the modes swap.
	 */
	const rainLead = 3

	/** Height the explosions go off at, out of sight below the view. */
	const burstY = -7
	/** How high exploding items fly: from mid-view to just past the top. */
	const burstPeak = [-0.5, 5.5] as const
	/** Items per explosion when quiet, and at full energy, per `rateWidth`. */
	const burstItems = [5, 9] as const
	/** Seconds after an explosion or a throw before a kick can set off the next. */
	const beatGap = [0.9, 1.6] as const
	/** Seconds to wait for that kick before going anyway. */
	const beatPatience = 0.4
	/** Gravity on exploding items: the scene's own is far too gentle for them. */
	const burstGravityScale = 9

	/** Items sucked up per second. */
	const tornadoRate = 18
	/** Heights the funnel spans, a little past the view at both ends. */
	const tornadoY = [-8.5, 10] as const
	/** Its radius at the bottom and at the top. */
	const tornadoRadius = [0.4, 5.5] as const
	/** How far behind the falling food its middle is, to keep it off the lens. */
	const tornadoZ = -3
	/** Speed around the middle when quiet, and at full energy. */
	const tornadoSpeed = [6, 10] as const
	/** Fastest it turns, in radians per second, so the narrow end isn't a blur. */
	const tornadoMaxTurn = 5
	/**
	 * Speed items are carried up at, at the bottom and at the top. Faster at the
	 * bottom, so they don't crowd the narrow end and push it wide.
	 */
	const tornadoLift = [5, 2] as const
	/** How firmly items are steered onto their path around it, per second. */
	const tornadoSteer = 8
	/** Gravity on the items it lets go of at the end. */
	const tornadoReleaseGravityScale = 4

	/** Items per throw in the food fight, when quiet and at full energy. */
	const throwItems = [6, 11] as const
	/** Seconds a thrown item takes to reach the middle. */
	const throwSeconds = [0.8, 1.15] as const
	/** Seconds before the other side throws back. */
	const throwBackDelay = 0.2
	const throwGravityScale = 6

	interface Item extends Food {
		body: RapierRigidBody
		/** Whether it's falling as rain, which a passing tornado leaves alone. */
		raining: boolean
	}

	// Quaternius food pack: every model is a top-level node named after its file,
	// at its own scale.
	const suspend = useSuspense()
	const dracoLoader = useDraco('/draco/')
	const glb = suspend(useGltf('/glb/foods.glb', { dracoLoader }))

	let batch = $state.raw<BatchedMesh>()
	/** Items waiting to be dropped. */
	let parked: Item[] = []
	/** Items currently in the air. */
	const active = new Set<Item>()
	/** Fractional items owed by the spawn rate. */
	let owed = 0

	$effect(() => {
		if (!$glb) return

		const material = createCartoonMaterial()
		const created = createFoods($glb.scene, material, copies)
		const items = created.foods.map((food): Item => {
			const body = world.createRigidBody(
				rapier.RigidBodyDesc.dynamic().setEnabled(false)
			)
			const { x, y, z } = food.halfExtents
			world.createCollider(rapier.ColliderDesc.cuboid(x, y, z), body)
			return { ...food, body, raining: false }
		})
		parked = [...items]
		batch = created.batch

		return () => {
			for (const { body } of items) world.removeRigidBody(body)
			parked = []
			active.clear()
			batch = undefined
			// Threlte disposes the batch and its geometry, but not its material.
			material.dispose()
		}
	})

	const park = (item: Item) => {
		active.delete(item)
		batch?.setVisibleAt(item.instance, false)
		item.body.setEnabled(false)
		parked.push(item)
	}

	const viewSlope = Math.tan(((fov / 2) * Math.PI) / 180)

	/** How far above the middle the view reaches, at a depth. */
	const viewTop = (z: number) => Math.max(cameraZ - z, 0) * viewSlope

	/** How far to the side of the middle the view reaches, at a depth. */
	const viewSide = (z: number) =>
		(spawnWidth / 2) * (Math.max(cameraZ - z, 0) / cameraZ)

	const randomIn = ([min, max]: readonly [number, number]) =>
		min + Math.random() * (max - min)

	/** Puts a waiting item into the scene, spinning at random. */
	const release = (
		item: Item,
		position: { x: number; y: number; z: number },
		velocity: { x: number; y: number; z: number },
		spin: number,
		gravityScale: number
	) => {
		const { body } = item
		item.raining = false
		body.setEnabled(true)
		body.setGravityScale(gravityScale, true)
		body.setTranslation(position, true)
		body.setLinvel(velocity, true)
		body.setAngvel(
			{
				x: (Math.random() - 0.5) * spin,
				y: (Math.random() - 0.5) * spin,
				z: (Math.random() - 0.5) * spin,
			},
			true
		)
		batch?.setVisibleAt(item.instance, true)
		active.add(item)
	}

	/** Drops an item in, as if it had already been falling for `age` seconds. */
	const drop = (item: Item, age = 0) => {
		const gravity = world.gravity.y
		release(
			item,
			{
				x: (Math.random() - 0.5) * spawnWidth,
				y: spawnY + 0.5 * gravity * age * age,
				z: Math.random() - 0.5,
			},
			{ x: 0, y: gravity * age, z: 0 },
			2,
			1
		)
		item.raining = true
	}

	/** A value between two ends, following the music's energy. */
	const byEnergy = ([quiet, loud]: readonly [number, number]) =>
		quiet + (loud - quiet) * analyser.energyCurve

	/** Blasts a fan of items up into view from one spot below it. */
	const explode = () => {
		const gravity = -world.gravity.y * burstGravityScale
		const x = (Math.random() - 0.5) * spawnWidth * 0.7
		const count = Math.min(
			Math.round(byEnergy(burstItems) * rateScale),
			parked.length
		)

		for (let i = 0; i < count; i += 1) {
			const item = takeParked()
			if (!item) return
			// From -1, the left of the fan, to 1, the right.
			const side = ((i + Math.random()) / count) * 2 - 1
			// Items start spread out, so they don't all collide at once.
			const z = Math.random() * 2 - 1
			const y = Math.min(burstY - Math.random() * 2, -viewTop(z) - item.radius)
			// The middle of the fan flies highest.
			const peak = randomIn(burstPeak) - Math.abs(side) * 1.5
			release(
				item,
				{ x: x + side * 1.8, y, z },
				{
					x: side * 3.2,
					y: Math.sqrt(2 * gravity * (peak - y)),
					z: (Math.random() - 0.5) * 0.6,
				},
				10,
				burstGravityScale
			)
		}
	}

	/** Throws a clump of items in from the left (-1) or right (1). */
	const throwFrom = (side: -1 | 1) => {
		const gravity = -world.gravity.y * throwGravityScale
		const startY = randomIn([-3, 1])
		const count = Math.round(byEnergy(throwItems))

		for (let i = 0; i < count; i += 1) {
			const item = takeParked()
			if (!item) return
			const z = randomIn([-0.7, 0.7])
			const x = side * (viewSide(z) + item.radius + Math.random() * 2)
			const y = startY + randomIn([-1.5, 1.5])
			// Aim an arc at a spot near the middle, where the two sides meet.
			const seconds = randomIn(throwSeconds)
			const targetX = randomIn([-1, 1])
			const targetY = randomIn([-1.5, 2.5])
			release(
				item,
				{ x, y, z },
				{
					x: (targetX - x) / seconds,
					y: (targetY - y) / seconds + 0.5 * gravity * seconds,
					z: 0,
				},
				12,
				throwGravityScale
			)
		}
	}

	/** Sideways position of the tornado's middle: it wanders, and bends. */
	const tornadoX = (y: number) =>
		Math.sin(elapsed * 0.55 - y * 0.12) * spawnWidth * 0.2

	/** How far up the tornado a height is, from 0 to 1. */
	const tornadoUp = (y: number) => {
		const [low, high] = tornadoY
		return Math.min(Math.max((y - low) / (high - low), 0), 1)
	}

	const tornadoLiftAt = (y: number) => {
		const [bottom, top] = tornadoLift
		return bottom + (top - bottom) * Math.sqrt(tornadoUp(y))
	}

	const tornadoRadiusAt = (y: number) => {
		const [narrow, wide] = tornadoRadius
		// Flares on kicks, and stays inside narrow windows.
		const radius = (narrow + (wide - narrow) * tornadoUp(y) ** 1.6) * kickFlare
		return Math.min(radius, spawnWidth * 0.4)
	}
	let kickFlare = 1

	const suckUp = (item: Item) => {
		const angle = Math.random() * Math.PI * 2
		const radius = tornadoRadiusAt(tornadoY[0])
		const z = tornadoZ + Math.sin(angle) * radius
		const y = -viewTop(z) - item.radius
		release(
			item,
			{
				x: tornadoX(y) + Math.cos(angle) * radius,
				y,
				z,
			},
			{ x: 0, y: tornadoLiftAt(y), z: 0 },
			8,
			0
		)
	}

	/** Steers everything in the air around the tornado and up it. */
	const spinTornado = (dt: number) => {
		kickFlare = 1 + analyser.kick * 0.25
		const speed = byEnergy(tornadoSpeed)
		const steer = 1 - Math.exp(-tornadoSteer * dt)

		for (const item of active) {
			// Rain that's early for its own turn, right after this one.
			if (item.raining) continue
			const { body } = item
			const { x, y, z } = body.translation()
			// The view reaches higher at the back of the funnel than at the front.
			if (y > viewTop(z) + item.radius) {
				park(item)
				continue
			}

			const outX = x - tornadoX(y)
			const outZ = z - tornadoZ
			const distance = Math.max(Math.hypot(outX, outZ), 0.01)
			const dirX = outX / distance
			const dirZ = outZ / distance
			// Around the tornado, and in or out toward its wall. Steering lags
			// behind the turn, which would let items drift outward, so lean in.
			const around = Math.min(speed, distance * tornadoMaxTurn)
			const lean = around ** 2 / distance / tornadoSteer
			const pull = Math.max(
				Math.min((tornadoRadiusAt(y) - distance) * 5 - lean, 9),
				-9
			)

			const velocity = body.linvel()
			const targetX = dirX * pull - dirZ * around
			const targetZ = dirZ * pull + dirX * around
			body.setLinvel(
				{
					x: velocity.x + (targetX - velocity.x) * steer,
					y: velocity.y + (tornadoLiftAt(y) - velocity.y) * steer,
					z: velocity.z + (targetZ - velocity.z) * steer,
				},
				true
			)
		}
	}

	/** Takes hold of everything in the air, rain included. */
	const startTornado = () => {
		owed = 0
		for (const item of active) {
			item.raining = false
			item.body.setGravityScale(0, true)
		}
	}

	const endTornado = () => {
		for (const item of active) {
			if (item.raining) continue
			item.body.setGravityScale(tornadoReleaseGravityScale, true)
		}
	}

	/** Takes a random waiting item, so the mix of foods varies. */
	const takeParked = () => {
		const index = Math.floor(Math.random() * parked.length)
		return parked.splice(index, 1)[0]
	}

	/** Fills the whole height with food, so the page doesn't open empty. */
	const fillSky = () => {
		const fallSeconds = Math.sqrt((2 * (floorY - spawnY)) / world.gravity.y)
		const count = Math.min(
			Math.round(openingRate * rateScale * fallSeconds),
			parked.length
		)
		for (let i = 0; i < count; i += 1) {
			const item = takeParked()
			// Evenly spaced in time, a little jittered.
			if (item) drop(item, ((i + Math.random()) / count) * fallSeconds)
		}
	}

	let filled = false
	let elapsed = 0
	let mode: Mode = 'rain'
	/** Seconds until a kick can set off an explosion or a throw. */
	let beatWait = 0
	/** Which side throws next, and seconds until the other throws back. */
	let side: -1 | 1 = 1
	let throwBackIn = Infinity

	/** Modes still to come before they're shuffled again. */
	let upcoming: Mode[] = modes.filter((other) => other !== mode)
	shuffle(upcoming)

	/** Every mode gets a turn before any repeats, and never twice in a row. */
	const pickMode = (previous: Mode): Mode => {
		if (upcoming.length === 0) {
			upcoming = [...modes]
			shuffle(upcoming)
			if (upcoming[0] === previous) upcoming.reverse()
		}
		return upcoming.shift() ?? previous
	}

	/** Picked a turn ahead, so rain can start falling before its own. */
	let nextMode = pickMode(mode)
	/** Seconds left of this mode's turn. */
	let modeLeft = modeSeconds

	const changeMode = () => {
		if (mode === 'tornado') endTornado()
		if (nextMode === 'tornado') startTornado()
		// Explosions and food fights start with a bang.
		beatWait = -beatPatience
		throwBackIn = Infinity
		mode = nextMode
		nextMode = pickMode(mode)
		modeLeft += modeSeconds
	}

	/** Whether to set off the next explosion or throw: on a kick, if one comes. */
	const onBeat = (dt: number) => {
		beatWait -= dt
		const due =
			(beatWait <= 0 && analyser.kickOnset) || beatWait <= -beatPatience
		if (due) beatWait = randomIn(beatGap)
		return due
	}

	useTask(
		(dt) => {
			if (!filled) {
				if (!batch) return
				filled = true
				fillSky()
			}

			elapsed += dt

			modeLeft -= dt
			if (modeLeft <= 0) changeMode()

			if (mode === 'tornado') {
				owed = Math.min(owed + tornadoRate * dt, 3)
				while (owed >= 1 && parked.length > 0) {
					owed -= 1
					const item = takeParked()
					if (item) suckUp(item)
				}
				spinTornado(dt)
			} else if (mode === 'explosions') {
				if (onBeat(dt)) explode()
			} else if (mode === 'fight') {
				throwBackIn -= dt
				if (throwBackIn <= 0) {
					throwFrom(side)
					throwBackIn = Infinity
				}
				if (onBeat(dt)) {
					throwFrom(side)
					side = side === 1 ? -1 : 1
					throwBackIn = throwBackDelay
				}
			}

			const raining = (modeLeft > rainLead ? mode : nextMode) === 'rain'
			if (!raining) return

			// Spawn rate follows the music.
			const rate =
				(minRate + (maxRate - minRate) * analyser.energyCurve) * rateScale
			owed = Math.min(owed + rate * dt, 3)
			while (owed >= 1 && parked.length > 0) {
				owed -= 1
				const item = takeParked()
				if (item) drop(item)
			}
		},
		// Run just before the physics step. A body teleported in `drop` is then
		// picked up by this step; teleporting after it would render one frame at
		// the stale (parked, scene centre) position, which strobes.
		{ stage: simulationStage, before: simulationTask }
	)

	const matrix = new Matrix4()
	const scale = new Vector3(1, 1, 1)
	const position = new Vector3()
	const rotation = new Quaternion()

	// Move the food to where the physics step left it.
	useTask(
		() => {
			if (!batch) return
			for (const item of active) {
				position.copy(item.body.translation())
				// Food flung far away has farther to fall before it's out of view.
				const lowest = -viewTop(position.z) - item.radius
				if (position.y < Math.min(floorY, lowest)) {
					park(item)
					continue
				}
				rotation.copy(item.body.rotation())
				batch.setMatrixAt(
					item.instance,
					matrix.compose(position, rotation, scale)
				)
			}
		},
		{ stage: simulationStage, after: simulationTask }
	)
</script>

<T.PerspectiveCamera
	makeDefault
	{fov}
	position.z={cameraZ}
>
	<OrbitControls />
</T.PerspectiveCamera>

{#if batch}
	<T is={batch} />
{/if}
