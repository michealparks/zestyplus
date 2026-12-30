<script lang="ts">
	import { T, useTask } from '@threlte/core/webgpu'
	import { Quaternion, Vector3, type PerspectiveCamera } from 'three'
	import { useAnalyser } from '#lib'

	import Ribbon, { dashTrip, type RibbonPath } from './Ribbon.svelte'

	const analyser = useAnalyser()

	interface Trigger {
		on: boolean
		dashOffset: number
		/** How fast the dash travels along the ribbon, per second. */
		speed: number
		/** Multiplier on how wide the ribbon swells. */
		thickness: number
		/** Length of the ribbon's one dash, as a fraction of the ribbon. */
		dashLength: number
		color: string
		/** A new seed on each launch gives the ribbon a new path. */
		seed: number
		path: RibbonPath
		pathSize: number
		wobble: number
		/** The path shared with the other ribbons in its group. */
		groupSeed: number
		/** Where it sits in its group's bundle. */
		groupX: number
		/** The center of its group's bundle. */
		groupAnchorX: number
		/** Its angle around the braid when the group twists together. */
		braidPhase: number
	}

	type Drum = 'kick' | 'snare' | 'hat'

	/**
	 * Each drum has its own look: kicks are thick, slow and warm; snares
	 * medium; hats thin, fast and bright.
	 */
	const drums: Record<
		Drum,
		Pick<
			Trigger,
			| 'speed'
			| 'thickness'
			| 'dashLength'
			| 'color'
			| 'path'
			| 'pathSize'
			| 'wobble'
		>
	> = {
		// Big, lazy sweeps.
		kick: {
			speed: 0.35,
			thickness: 1.6,
			dashLength: 0.5,
			color: '#ff4a12',
			path: 'sweep',
			pathSize: 1.3,
			wobble: 0.25,
		},
		// Coils.
		snare: {
			speed: 0.6,
			thickness: 0.8,
			dashLength: 0.33,
			color: '#ff2f9a',
			path: 'spiral',
			pathSize: 1,
			wobble: 0.15,
		},
		// Small, tight flicks.
		hat: {
			speed: 1.3,
			thickness: 0.2,
			dashLength: 0.17,
			color: '#a8ecff',
			path: 'sweep',
			pathSize: 0.5,
			wobble: 0.08,
		},
	}

	const count = 50

	const triggers: Trigger[] = $state(
		Array.from({ length: count }).map(() => ({
			on: false,
			dashOffset: 0,
			speed: 0.5,
			thickness: 1,
			dashLength: 0.33,
			color: '#ffffff',
			seed: Math.random(),
			path: 'sweep' as RibbonPath,
			pathSize: 1,
			wobble: 0.15,
			groupSeed: Math.random(),
			groupX: 0,
			groupAnchorX: 0,
			braidPhase: 0,
		}))
	)

	const ribbons = Array.from({ length: count }).map((_, i) => ({
		// Centered on the origin, so the camera orbits the middle of the set.
		x: (i - (count - 1) / 2) * 0.4,
		// A few thin widths, cycling. The old formula went negative after the
		// first ribbon, so nearly all were clamped to the same width.
		baseWidth: 0.002 + (i % 5) * 0.003,
	}))

	// Ribbons launch in a shuffled order, so successive hits don't just march
	// left to right across the set.
	const order = Array.from({ length: count }, (_, i) => i).sort(
		() => Math.random() - 0.5
	)
	let next = 0

	// --- Groups ---------------------------------------------------------------

	/** Hits of one drum this close together (s) join the same group. */
	const GROUP_WINDOW = 1.5
	/** Most ribbons in one group. */
	const GROUP_MAX = 8
	/** Space between neighbors in a bundle, as in the original layout. */
	const GROUP_SPACING = 0.4

	/**
	 * Nearby colors that sometimes stand in for a drum's own, so a bundle
	 * occasionally arrives in a different shade.
	 */
	const accents: Record<Drum, string[]> = {
		kick: ['#ffae1a', '#ff6a4d'], // amber, coral
		snare: ['#a63dff', '#e02cff'], // violet, magenta
		hat: ['#4d8dff', '#d2b8ff'], // electric blue, lilac
	}
	/** Chance that a new group takes an accent color. */
	const ACCENT_CHANCE = 0.2

	interface Group {
		seed: number
		color: string
		anchorX: number
		members: number
		lastHit: number
	}

	const groups: Partial<Record<Drum, Group>> = {}
	const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))
	let time = 0

	/** The drum's current group, or a fresh one if it's gone quiet or full. */
	const joinGroup = (drum: Drum) => {
		let group = groups[drum]
		if (
			!group ||
			time - group.lastHit > GROUP_WINDOW ||
			group.members >= GROUP_MAX
		) {
			const palette = accents[drum]
			group = {
				seed: Math.random(),
				color:
					Math.random() < ACCENT_CHANCE
						? palette[Math.floor(Math.random() * palette.length)]
						: drums[drum].color,
				anchorX: (Math.random() * 2 - 1) * 4,
				members: 0,
				lastHit: time,
			}
			groups[drum] = group
		}
		// Fill outward from the anchor: 0, +1, -1, +2, -2, ...
		const k = group.members
		const slot = k % 2 === 1 ? (k + 1) / 2 : -k / 2
		group.members += 1
		group.lastHit = time
		return {
			seed: group.seed,
			color: group.color,
			x: group.anchorX + slot * GROUP_SPACING,
			anchorX: group.anchorX,
			// Spread strands evenly around the braid, whatever the group size.
			braidPhase: k * GOLDEN_ANGLE,
		}
	}

	// --- Vibe ------------------------------------------------------------------

	/**
	 * 0 = ribbons move together in bundles, 1 = each goes its own way. Read by
	 * every ribbon each frame, so it's a plain object rather than state.
	 */
	const scatter = { value: 0 }
	/** Drum hits counted over roughly the last `VIBE_WINDOW` seconds. */
	let recentHits = 0
	const VIBE_WINDOW = 8
	/** Seconds for the look to drift most of the way to a new target. */
	const VIBE_EASE = 6
	/** Hit rates (per second) that count as calm and as busy. */
	const CALM_RATE = 1
	const BUSY_RATE = 5

	const clamp01 = (x: number) => Math.min(1, Math.max(0, x))

	// Every so often the ribbons gather into bundles for a few seconds
	// whatever the vibe, so the grouped look always shows up.
	/** Seconds between gathers. */
	const GATHER_EVERY: [number, number] = [18, 35]
	/** How long a gather holds, in seconds. */
	const GATHER_FOR: [number, number] = [4, 8]
	/** Seconds to pull together once a gather starts. */
	const GATHER_EASE = 1
	/** A due gather waits this long (s) for a kick to start on. */
	const GATHER_WAIT = 2

	const between = ([min, max]: [number, number]) =>
		min + Math.random() * (max - min)

	let nextGather = between(GATHER_EVERY)
	let gatherUntil = -Infinity

	// About once a minute, bundles twist into braids for a few seconds.
	/**
	 * How much groups twist into braids (0..1). Read by every ribbon each
	 * frame, like `scatter`.
	 */
	const braid = { value: 0 }
	/** Seconds between braids. */
	const BRAID_EVERY: [number, number] = [50, 75]
	/** How long a braid holds, in seconds. */
	const BRAID_FOR: [number, number] = [4, 7]
	/** Seconds to wind up, and to unwind. */
	const BRAID_IN = 0.8
	const BRAID_OUT = 1.5

	let nextBraid = between(BRAID_EVERY)
	let braidUntil = -Infinity

	const updateVibe = (delta: number) => {
		recentHits *= Math.exp(-delta / VIBE_WINDOW)
		const rate = recentHits / VIBE_WINDOW
		const busy = clamp01((rate - CALM_RATE) / (BUSY_RATE - CALM_RATE))

		// Start a due gather on a kick, so it lands on the beat.
		if (
			time >= nextGather &&
			(analyser.kickOnset || time >= nextGather + GATHER_WAIT)
		) {
			gatherUntil = time + between(GATHER_FOR)
			nextGather = gatherUntil + between(GATHER_EVERY)
		}
		// Start a due braid on a kick too. Braiding needs the ribbons bundled,
		// so it also gathers them for as long as it lasts.
		if (
			time >= nextBraid &&
			(analyser.kickOnset || time >= nextBraid + GATHER_WAIT)
		) {
			braidUntil = time + between(BRAID_FOR)
			nextBraid = braidUntil + between(BRAID_EVERY)
			gatherUntil = Math.max(gatherUntil, braidUntil)
		}
		const braiding = time < braidUntil
		braid.value +=
			((braiding ? 1 : 0) - braid.value) *
			(1 - Math.exp(-delta / (braiding ? BRAID_IN : BRAID_OUT)))

		const gathering = time < gatherUntil

		// Busy, loud passages scatter; calm ones gather into bundles.
		const target = gathering
			? 0
			: clamp01(0.6 * busy + 0.4 * analyser.energyCurve)
		const ease = gathering ? GATHER_EASE : VIBE_EASE
		scatter.value += (target - scatter.value) * (1 - Math.exp(-delta / ease))
	}

	// --- Camera -----------------------------------------------------------------

	/** Distance when ribbons bundle or braid: back far enough to see shapes. */
	const CAMERA_FAR = 10
	/** Distance when they scatter: in among them. */
	const CAMERA_NEAR = 4
	/** Orbit speed in radians per second, a bit faster when it's busy. */
	const ORBIT_SPEED = 0.12
	/** Height the ribbons are centered on. */
	const CENTER_Y = 3

	// Every so often the camera glides to a second view: under the ribbons,
	// looking straight up and slowly turning, as this page used to.
	/** Seconds between switching views. */
	const VIEW_EVERY = 60
	/** Seconds the glide between views takes. */
	const VIEW_GLIDE = 10
	/** Where the under view sits. */
	const UNDER_POSITION = new Vector3(0, 0, 0)
	/** How fast the under view turns, in radians per second. */
	const UNDER_SPIN = (Math.PI * 2) / 30

	let camera = $state.raw<PerspectiveCamera>()
	let orbitAngle = 0
	let orbitRadius = CAMERA_FAR

	/** 0 = orbit view, 1 = under view; eased between when switching. */
	let viewProgress = 0
	let viewGoal = 0
	let nextViewSwitch = VIEW_EVERY
	let underAngle = 0

	const orbitPosition = new Vector3()
	const orbitQuaternion = new Quaternion()
	const underQuaternion = new Quaternion()
	const lookUp = new Quaternion().setFromAxisAngle(
		new Vector3(1, 0, 0),
		Math.PI / 2
	)
	const spin = new Quaternion()
	const Y_AXIS = new Vector3(0, 1, 0)

	const easeInOutCubic = (t: number) =>
		t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2

	const updateCamera = (delta: number) => {
		if (!camera) return

		if (time >= nextViewSwitch) {
			viewGoal = 1 - viewGoal
			nextViewSwitch = time + VIEW_EVERY
		}
		const step = delta / VIEW_GLIDE
		viewProgress =
			viewGoal > viewProgress
				? Math.min(viewGoal, viewProgress + step)
				: Math.max(viewGoal, viewProgress - step)
		const blend = easeInOutCubic(viewProgress)

		orbitAngle += delta * ORBIT_SPEED * (1 + 0.5 * scatter.value)

		// Pull back to frame bundles and braids, move in when scattered, and
		// drift in and out slowly on top of that.
		const pullBack = Math.max(1 - scatter.value, braid.value)
		const goal =
			CAMERA_NEAR +
			(CAMERA_FAR - CAMERA_NEAR) * pullBack +
			Math.sin(time * 0.07) * 1.2
		orbitRadius += (goal - orbitRadius) * (1 - Math.exp(-delta / 2))

		orbitPosition.set(
			Math.cos(orbitAngle) * orbitRadius,
			CENTER_Y + Math.sin(time * 0.11) * 1.8,
			Math.sin(orbitAngle) * orbitRadius
		)
		camera.position.copy(orbitPosition)
		// Let the aim wander a little so the framing never feels locked.
		camera.lookAt(
			Math.sin(time * 0.05) * 0.8,
			CENTER_Y + Math.sin(time * 0.09) * 0.5,
			0
		)
		if (blend === 0) return
		orbitQuaternion.copy(camera.quaternion)

		// The under view: face straight up, then turn around the vertical.
		// Built directly, since lookAt can't settle on a roll when aimed
		// straight up.
		underAngle += delta * UNDER_SPIN
		underQuaternion
			.copy(spin.setFromAxisAngle(Y_AXIS, underAngle))
			.multiply(lookUp)

		camera.position.lerpVectors(orbitPosition, UNDER_POSITION, blend)
		camera.quaternion.slerpQuaternions(orbitQuaternion, underQuaternion, blend)
	}

	/** Launch the next idle ribbon with this drum's look. */
	const launch = (drum: Drum, envelope: number) => {
		for (let tries = 0; tries < count; tries += 1) {
			const trigger = triggers[order[next]]
			next = (next + 1) % count
			if (trigger.on) continue

			const look = drums[drum]
			trigger.on = true
			// Start with the dash just past the far end, so nothing pops in.
			trigger.dashOffset = dashTrip(look.dashLength).start
			trigger.speed = look.speed
			trigger.dashLength = look.dashLength
			// Harder hits swell wider.
			trigger.thickness = look.thickness * (0.6 + 0.6 * Math.min(1, envelope))
			trigger.seed = Math.random()
			trigger.path = look.path
			trigger.pathSize = look.pathSize
			trigger.wobble = look.wobble
			const group = joinGroup(drum)
			trigger.groupSeed = group.seed
			// The whole group shares one color.
			trigger.color = group.color
			trigger.groupX = group.x
			trigger.groupAnchorX = group.anchorX
			trigger.braidPhase = group.braidPhase
			return
		}
	}

	useTask((delta) => {
		time += delta

		const hit = (drum: Drum, envelope: number) => {
			recentHits += 1
			launch(drum, envelope)
		}
		if (analyser.kickOnset) hit('kick', analyser.kick)
		if (analyser.snareOnset) hit('snare', analyser.snare)
		if (analyser.hatOnset) hit('hat', analyser.hat)

		updateVibe(delta)
		updateCamera(delta)

		for (const trigger of triggers) {
			if (!trigger.on) continue
			trigger.dashOffset += delta * trigger.speed
			// Switch off only once the dash has fully left the near end.
			if (trigger.dashOffset >= dashTrip(trigger.dashLength).end) {
				trigger.on = false
			}
		}
	})
</script>

<T.PerspectiveCamera
	makeDefault
	bind:ref={camera}
/>

{#each ribbons as ribbon, index (ribbon)}
	<Ribbon
		x={ribbon.x}
		groupX={triggers[index].groupX}
		groupSeed={triggers[index].groupSeed}
		groupAnchorX={triggers[index].groupAnchorX}
		braidPhase={triggers[index].braidPhase}
		{scatter}
		{braid}
		baseWidth={ribbon.baseWidth}
		opacity={triggers[index].on ? 1 : 0}
		dashOffset={triggers[index].dashOffset}
		dashLength={triggers[index].dashLength}
		thickness={triggers[index].thickness}
		color={triggers[index].color}
		seed={triggers[index].seed}
		path={triggers[index].path}
		pathSize={triggers[index].pathSize}
		wobble={triggers[index].wobble}
	/>
{/each}

<Ribbon
	position.x={-1}
	baseWidth={0.01}
	baseDashOffset={0.2}
	seed={0.11}
/>

<Ribbon
	position.x={-1.5}
	baseWidth={0.005}
	baseDashOffset={0.3}
	seed={0.42}
	path="spiral"
/>

<Ribbon
	position.x={1.5}
	baseWidth={0.005}
	baseDashOffset={0.4}
	seed={0.77}
/>
