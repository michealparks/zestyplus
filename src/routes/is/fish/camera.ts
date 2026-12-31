import { Vector3 } from 'three'
import { cameraZ, type School, type Shoal } from './swim'

// A slow diver with a camera. It follows one school after another, trailing
// just behind and beside them. Every few schools it lets go and pulls back to
// a wide view, and now and then it sinks below the whale to watch it pass
// overhead. It always faces roughly into the tank (-z), where the fish are.

type Shot = 'follow' | 'wide' | 'pass'

/** A value that eases toward a moving goal, with no sudden starts or stops. */
interface Eased {
	value: number
	velocity: number
}

export interface CameraRig {
	shot: Shot
	/** Seconds since the shot changed. */
	age: number
	/** Seconds left in this shot. */
	remaining: number
	/** The school being followed, and how far above it the camera rides. */
	subject?: { shoal: Shoal; school: School; rise: number }
	/** Schools left to follow before the next wide view. */
	untilWide: number
	/** Where the camera waits for the whale, and which way it is crossing. */
	anchor: Vector3
	crossing: 1 | -1
	/** Whether the whale is being called over for a pass. */
	calling: boolean
	/** Seconds since the last whale pass, and when to have one regardless. */
	sincePass: number
	passBy: number
	/** Seconds the music has been quiet. */
	quiet: number
	/** Very slow loudness, 0 to 1. */
	energy: number
	/** Speed the camera is carried along at, matching the school it follows. */
	carried: Vector3
	x: Eased
	y: Eased
	z: Eased
	yaw: Eased
	pitch: Eased
	/** The final camera pose, including the diver's sway. */
	position: Vector3
	rotation: { yaw: number; pitch: number; roll: number }
}

// ---- Tuning ----
/** Seconds the camera takes to settle into a new place. */
const settleTime = 4.5
/** Fastest the camera pans, in radians per second. */
const maxTurn = 0.45
/** Farthest the camera turns from facing straight into the tank. */
const maxYaw = 1.1
/** Closest the camera goes to the back of the tank while following. */
const minZ = -8
/** Shortest time between whale passes, in seconds. */
const passGap = 60
/** Quieter than this, for this many seconds, calls the whale. */
const quietLevel = 0.2
const quietSeconds = 4
/** How far under, and in front of, the whale the camera waits. */
const passBelow = 7.5
const passFront = 12

const random = (min: number, max: number) => min + Math.random() * (max - min)
const clamp = (value: number, min: number, max: number) =>
	Math.min(max, Math.max(min, value))

const eased = (value = 0): Eased => ({ value, velocity: 0 })

/**
 * Critically damped spring: reaches `goal` in about `time` seconds, moving no
 * faster than about `maxSpeed`.
 */
const ease = (
	state: Eased,
	goal: number,
	time: number,
	dt: number,
	maxSpeed = Infinity
) => {
	const omega = 2 / time
	const decay = Math.exp(-omega * dt)
	const reach = maxSpeed * time
	const change = clamp(state.value - goal, -reach, reach)
	const from = state.value - change
	const temp = (state.velocity + omega * change) * dt
	state.velocity = (state.velocity - omega * temp) * decay
	state.value = from + (change + temp) * decay
}

export const createCameraRig = (): CameraRig => ({
	// Picks a school to follow on the first frame.
	shot: 'follow',
	age: 0,
	remaining: 0,
	untilWide: 3,
	anchor: new Vector3(),
	crossing: 1,
	calling: false,
	sincePass: 0,
	passBy: random(120, 180),
	quiet: 0,
	energy: 0,
	carried: new Vector3(),
	x: eased(),
	y: eased(),
	z: eased(cameraZ),
	yaw: eased(),
	pitch: eased(),
	position: new Vector3(0, 0, cameraZ),
	rotation: { yaw: 0, pitch: 0, roll: 0 },
})

const startWide = (rig: CameraRig) => {
	rig.shot = 'wide'
	rig.age = 0
	rig.remaining = random(12, 17)
	rig.untilWide = Math.random() < 0.5 ? 2 : 3
}

const startFollow = (rig: CameraRig, shoals: Shoal[]) => {
	const previous = rig.subject?.school
	const others = shoals
		.filter(({ species }) => species.model !== 'Whale')
		.flatMap((shoal) => shoal.schools.map((school) => ({ shoal, school })))
		.filter(({ school }) => school !== previous)
	// Rather one that isn't about to leave the tank.
	const central = others.filter(({ school }) => Math.abs(school.center.x) < 16)
	const choices = central.length > 0 ? central : others
	const choice = choices[Math.floor(Math.random() * choices.length)]
	if (!choice) return startWide(rig)

	rig.shot = 'follow'
	rig.age = 0
	// Louder music moves on sooner.
	rig.remaining = random(18, 26) * (1.2 - rig.energy * 0.4)
	rig.untilWide -= 1
	rig.subject = { ...choice, rise: random(-1.5, 2) }
}

/**
 * Brings the whale across the middle of the tank, nearer than it usually
 * swims, and starts the pass once it is lined up.
 */
const callWhale = (rig: CameraRig, whale: School) => {
	const { center, waypoint, yaw } = whale
	// Too far across to be worth meeting: have it come back the other way.
	if (center.x * rig.crossing > 8) rig.crossing = rig.crossing === 1 ? -1 : 1
	waypoint.set(center.x + rig.crossing * 25, 6, -4)

	const across = Math.sin(yaw) * rig.crossing
	const arriving = center.x * rig.crossing
	if (across > 0.8 && center.z > -17 && arriving > -30) {
		rig.shot = 'pass'
		rig.age = 0
		rig.calling = false
		rig.remaining = 40
		rig.anchor.set(
			center.x + rig.crossing * 20,
			center.y - passBelow,
			center.z + passFront
		)
	}
}

const goal = new Vector3()
const look = new Vector3()
const offset = new Vector3()
const aimFrom = new Vector3()
const away = new Vector3()

/** Drifts out of the way of big animals, so none swims through the lens. */
const backAway = (rig: CameraRig, shoals: Shoal[], dt: number) => {
	for (const { species, fish } of shoals) {
		if (species.length < 4) continue
		const reach = 3 + species.length * 0.7
		for (const { position } of fish) {
			away.copy(rig.position).sub(position)
			const distance = away.length()
			if (distance === 0 || distance >= reach) continue
			away.multiplyScalar(((1 - distance / reach) * 14 * dt) / distance)
			rig.x.velocity += away.x
			rig.y.velocity += away.y
			rig.z.velocity += away.z
		}
	}
}

export const updateCameraRig = (
	rig: CameraRig,
	shoals: Shoal[],
	loudness: number,
	time: number,
	dt: number
) => {
	rig.energy += (loudness - rig.energy) * (1 - Math.exp(-dt * 0.3))
	rig.quiet = loudness < quietLevel ? rig.quiet + dt : 0
	rig.remaining -= dt
	rig.age += dt
	rig.sincePass += dt

	const whale = shoals.find(({ species }) => species.model === 'Whale')
		?.schools[0]

	// ---- Choose the shot ----
	if (whale && rig.shot !== 'pass') {
		const quietEnough = rig.sincePass > passGap && rig.quiet > quietSeconds
		if (!rig.calling && (quietEnough || rig.sincePass > rig.passBy)) {
			rig.calling = true
			rig.crossing = whale.center.x > 0 ? -1 : 1
		}
		if (rig.calling) callWhale(rig, whale)
	}

	if (rig.shot === 'pass') {
		const past = whale
			? (whale.center.x - rig.anchor.x) * rig.crossing > 13
			: true
		if (whale && !past) {
			// Hold it on a straight, level course over the camera.
			whale.waypoint
				.copy(whale.center)
				.setX(whale.center.x + rig.crossing * 25)
				.setY(rig.anchor.y + passBelow)
				.setZ(rig.anchor.z - passFront)
		}
		if (past || rig.remaining <= 0) {
			rig.sincePass = 0
			rig.passBy = random(120, 180)
			startFollow(rig, shoals)
		}
	} else if (rig.remaining <= 0) {
		if (rig.shot === 'follow' && rig.untilWide <= 0) startWide(rig)
		else startFollow(rig, shoals)
	}

	// ---- Frame it ----
	// Louder music brings the camera a little closer and quickens it slightly.
	const settle = settleTime * (1.15 - rig.energy * 0.3)
	if (rig.shot === 'follow' && rig.subject) {
		const { shoal, school, rise } = rig.subject
		const { species } = shoal
		const distance =
			(species.spread + 2.5 + species.length * 1.2) * (1.1 - rig.energy * 0.2)
		look.copy(school.center)
		// Sit between beside it and behind it, swinging slowly round as it goes.
		offset
			.set(
				Math.sin(rig.age * 0.2) * 0.3 - Math.sin(school.yaw) * 0.45,
				0,
				1 - Math.cos(school.yaw) * 0.45
			)
			.setLength(distance)
		goal.copy(look).add(offset)
		goal.y += rise
		goal.z = Math.max(minZ, goal.z)
	} else if (rig.shot === 'pass' && whale) {
		goal.copy(rig.anchor)
		// The whale crosses quickly from this close, so aim nearer its head.
		look.copy(whale.center)
		look.x += rig.crossing * 5
	} else {
		// Pull right back, in a slow arc around the middle of the tank.
		look.set(0, 0, -4)
		const angle = Math.sin(time * 0.15) * 0.45
		const radius = cameraZ + 6 - rig.energy * 3
		goal.set(
			Math.sin(angle) * radius,
			Math.sin(time * 0.11) * 3,
			look.z + Math.cos(angle) * radius
		)
	}

	// Set off slowly after a change of shot, rather than lurching away.
	const glide = settle * (1 + 1.5 * Math.exp(-rig.age / 1.5))
	// Swim along at the school's speed, so easing only has to close the gap.
	// It is smoothed over a second or so, to leave out the surge of each hit.
	if (rig.shot === 'follow' && rig.subject) {
		away.copy(rig.subject.school.velocity)
	} else {
		away.set(0, 0, 0)
	}
	rig.carried.lerp(away, 1 - Math.exp(-dt * 0.9))
	rig.x.value += rig.carried.x * dt
	rig.y.value += rig.carried.y * dt
	rig.z.value += rig.carried.z * dt

	backAway(rig, shoals, dt)
	ease(rig.x, goal.x, glide, dt)
	ease(rig.y, goal.y, glide, dt)
	ease(rig.z, goal.z, glide, dt)

	// Aim from where the camera is going, not where it is, so it can't spin
	// round when it glides past something on the way. Once it has caught up
	// with a school, look straight at the fish.
	const turning = rig.shot === 'wide' ? 0.7 : 0.4
	aimFrom.copy(goal)
	if (rig.shot === 'follow' && rig.subject) {
		const caughtUp = clamp((rig.age - 2) / 4, 0, 1)
		aimFrom.lerp(rig.position, caughtUp)
		look.copy(rig.subject.school.center)
	}
	look.sub(aimFrom)
	const wantedYaw = Math.atan2(-look.x, -look.z)
	const yaw = clamp(wantedYaw, -maxYaw, maxYaw)
	// The school has doubled back out of sight: let it go.
	if (
		rig.shot === 'follow' &&
		rig.age > 8 &&
		Math.abs(wantedYaw) > maxYaw + 0.2
	) {
		rig.remaining = 0
	}
	const pitch = Math.atan2(look.y, Math.hypot(look.x, look.z))
	ease(rig.yaw, yaw, glide * turning, dt, maxTurn)
	ease(rig.pitch, pitch, glide * turning, dt, maxTurn)

	// ---- The diver's sway ----
	rig.position.set(
		rig.x.value + Math.sin(time * 0.23) * 0.6 + Math.sin(time * 0.41) * 0.2,
		rig.y.value + Math.sin(time * 0.31 + 1) * 0.4,
		rig.z.value + Math.sin(time * 0.17 + 2) * 0.4
	)
	rig.rotation.yaw = rig.yaw.value + Math.sin(time * 0.19 + 3) * 0.015
	rig.rotation.pitch = rig.pitch.value + Math.sin(time * 0.27 + 4) * 0.012
	rig.rotation.roll =
		Math.sin(time * 0.21 + 5) * 0.012 +
		clamp(rig.yaw.velocity * 0.15, -0.05, 0.05)
}
