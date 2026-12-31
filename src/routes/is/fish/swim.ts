import { Vector3 } from 'three'

/** How a species bends as it swims. */
export type Stroke =
	/** Tail sweeps side to side, like a fish or shark. */
	| 'side'
	/** Tail beats up and down, like a whale or dolphin. */
	| 'up'
	/** Wings flap, like a ray. */
	| 'wings'

/**
 * The part of the music a species swims to. Drums give one stroke per hit;
 * bass is a continuous swell, for the big, slow animals.
 */
export type Part = 'kick' | 'snare' | 'hat' | 'bass'

export interface Species {
	/** File name in /glb/fish. */
	model: string
	stroke: Stroke
	listens: Part
	/** Nose-to-tail length in world units. */
	length: number
	/** Fish in each school. */
	count: number
	/** Separate schools of this species. */
	schools: number
	/** How far a school spreads from its centre. */
	spread: number
	/** Cruising speed, in units per second. */
	speed: number
	/** Fastest the school can turn, in radians per second. */
	turn: number
	/** Tail (or wing) beats per second while cruising. */
	beat: number
	/** Size of the bend, relative to body length. */
	bend: number
	/** Nearest and farthest depth it swims at. The camera is at `cameraZ`. */
	depth: [near: number, far: number]
	/** Set on the biggest animals: smaller ones keep at least this far away. */
	clearance?: number
}

export interface Fish {
	position: Vector3
	velocity: Vector3
	/** Its place in the school, relative to the centre. */
	offset: Vector3
	/** Size relative to the species' length. */
	scale: number
	/** Position in the swim cycle, in radians. */
	phase: number
	/** Size of its strokes: small while gliding, big on a hit. */
	effort: number
	/** The school's `hit` as this fish feels it, eased at its own pace. */
	surge: number
	/** How strongly it reacts to a hit, so a school isn't in lockstep. */
	zest: number
	/** How quickly it reacts (per second), so hits ripple through a school. */
	reflex: number
	/** Lean into turns, in radians. */
	bank: number
	/** Random per fish, so no two drift or beat alike. */
	seed: number
}

export interface School {
	center: Vector3
	velocity: Vector3
	yaw: number
	pitch: number
	/** Current turning speed, eased so turns start and end gently. */
	yawRate: number
	waypoint: Vector3
	fish: Fish[]
}

export interface Shoal {
	species: Species
	schools: School[]
	/** Every fish of the species, across its schools. */
	fish: Fish[]
	/** Jumps to a hit's strength (or follows the bass), then fades. */
	hit: number
	/** `hit`, eased, so the school gathers speed rather than jolting. */
	surge: number
}

export interface Music {
	/** Overall speed multiplier. */
	pace: number
	/** 0 in silence, 1 while music plays. */
	playing: number
	/** Strength of a drum hit on the frame it lands, otherwise 0. */
	hits: Record<Exclude<Part, 'bass'>, number>
	/** Bass level, 0 to 1. */
	bass: number
}

/**
 * How each drum's surge plays out: how fast it fades (per second), how hard it
 * pushes, and how much of a full tail beat it adds. Hats come thick and fast,
 * so each one is a quick flick.
 */
const drums: Record<
	Exclude<Part, 'bass'>,
	{ fade: number; push: number; beats: number }
> = {
	kick: { fade: 3.5, push: 2.2, beats: 0.85 },
	snare: { fade: 4, push: 2.5, beats: 0.85 },
	hat: { fade: 6.5, push: 2.4, beats: 0.45 },
}

/** Between hits, fish coast at this share of their cruising speed. */
const glideSpeed = 0.62
/** ...while their tails idle at this share of their usual beat and size. */
const glideStroke = 0.5

export const cameraZ = 22
export const fov = 50

const maxPitch = 0.35
/** Everything but the biggest animals keeps this far from the camera. */
const cameraClearance = 2.5

const random = (min: number, max: number) => min + Math.random() * (max - min)
const clamp = (value: number, min: number, max: number) =>
	Math.min(max, Math.max(min, value))

/** Picks a new place to swim to, somewhere in or just outside the view. */
const pickWaypoint = (school: School, species: Species, aspect: number) => {
	const [near, far] = species.depth
	const z = random(far, near)
	const halfHeight = Math.tan(((fov / 2) * Math.PI) / 180) * (cameraZ - z)
	school.waypoint.set(
		random(-1, 1) * halfHeight * aspect,
		random(-0.75, 0.75) * halfHeight,
		z
	)
}

export const createShoal = (species: Species, aspect: number): Shoal => {
	const schools = Array.from({ length: species.schools }, () => {
		const school: School = {
			center: new Vector3(),
			velocity: new Vector3(),
			yaw: random(-Math.PI, Math.PI),
			pitch: 0,
			yawRate: 0,
			waypoint: new Vector3(),
			fish: [],
		}
		// Start at one waypoint, heading for another.
		pickWaypoint(school, species, aspect)
		school.center.copy(school.waypoint)
		pickWaypoint(school, species, aspect)

		school.fish = Array.from({ length: species.count }, () => {
			// Even spread through a flattened ball; a lone fish sits at its centre.
			const offset = new Vector3()
			if (species.count > 1) {
				offset
					.randomDirection()
					.multiplyScalar(species.spread * Math.cbrt(Math.random()))
				offset.y *= 0.6
			}
			return {
				position: school.center.clone().add(offset),
				velocity: new Vector3(
					Math.sin(school.yaw),
					0,
					Math.cos(school.yaw)
				).multiplyScalar(species.speed),
				offset,
				scale: random(0.8, 1.2),
				phase: random(0, Math.PI * 2),
				effort: 1,
				surge: 0,
				zest: random(0.5, 1.2),
				reflex: random(4, 14),
				bank: 0,
				seed: random(0, 100),
			}
		})
		return school
	})

	return {
		species,
		schools,
		fish: schools.flatMap((school) => school.fish),
		hit: 0,
		surge: 0,
	}
}

const heading = new Vector3()
const target = new Vector3()
const away = new Vector3()

/** Steers a school's centre toward its waypoint, with a limited turning circle. */
const steerSchool = (
	school: School,
	species: Species,
	pace: number,
	aspect: number,
	dt: number
) => {
	const speed = species.speed * pace
	const turn = species.turn * pace

	target.copy(school.waypoint).sub(school.center)
	// The arrival radius is wider than the turning circle, so a school can't
	// get stuck orbiting its waypoint.
	if (target.length() < (species.speed / species.turn) * 1.5) {
		pickWaypoint(school, species, aspect)
		target.copy(school.waypoint).sub(school.center)
	}

	const wantedYaw = Math.atan2(target.x, target.z)
	const wantedPitch = clamp(
		Math.atan2(target.y, Math.hypot(target.x, target.z)),
		-maxPitch,
		maxPitch
	)
	const yawError = Math.atan2(
		Math.sin(wantedYaw - school.yaw),
		Math.cos(wantedYaw - school.yaw)
	)
	const ease = 1 - Math.exp(-dt * 3)
	school.yawRate += (clamp(yawError * 2, -turn, turn) - school.yawRate) * ease
	school.yaw += school.yawRate * dt
	school.pitch += clamp(wantedPitch - school.pitch, -turn * dt, turn * dt)

	heading
		.set(
			Math.sin(school.yaw) * Math.cos(school.pitch),
			Math.sin(school.pitch),
			Math.cos(school.yaw) * Math.cos(school.pitch)
		)
		.multiplyScalar(speed)
	school.velocity.copy(heading)
	school.center.addScaledVector(heading, dt)
}

/** Adds a push away from `obstacle` to `target`, growing as a fish nears it. */
const avoid = (fish: Fish, obstacle: Vector3, clearance: number) => {
	away.copy(fish.position).sub(obstacle)
	const distance = away.length()
	if (distance === 0 || distance >= clearance) return
	target.addScaledVector(away, ((1 - distance / clearance) * 10) / distance)
}

export const updateShoals = (
	shoals: Shoal[],
	camera: Vector3,
	{ pace, playing, hits, bass }: Music,
	aspect: number,
	time: number,
	dt: number
) => {
	const giants = shoals.filter(({ species }) => species.clearance)

	for (const shoal of shoals) {
		const { species, schools } = shoal
		const { listens } = species

		// How far a full surge raises the speed (as a multiple of cruising), and
		// the tail beats per second it adds.
		let push: number
		let beats: number
		if (listens === 'bass') {
			shoal.hit = bass * bass
			push = 2
			beats = species.beat * 1.5
		} else {
			const drum = drums[listens]
			shoal.hit = Math.max(shoal.hit * Math.exp(-dt * drum.fade), hits[listens])
			push = drum.push
			// Over the whole fade this adds up to `drum.beats`, whatever the tempo.
			beats = drum.fade * drum.beats
		}
		shoal.surge += (shoal.hit - shoal.surge) * (1 - Math.exp(-dt * 10))

		// In silence they cruise as normal; with music they coast between hits.
		const coast = 1 + (glideSpeed - 1) * playing
		const idle = 1 + (glideStroke - 1) * playing
		const schoolPace = pace * (coast + push * shoal.surge)
		const topSpeed = species.speed * Math.max(pace, schoolPace) * 2.5
		const inSchool = species.count > 1

		for (const school of schools) {
			// Leaves the school's velocity in `heading`.
			steerSchool(school, species, schoolPace, aspect, dt)

			for (const fish of school.fish) {
				// Where this fish belongs: its place in the school, drifting a
				// little so the formation never looks rigid.
				target.copy(school.center)
				if (inSchool) {
					const drift = species.spread * 0.25
					target.add(fish.offset)
					target.x += Math.sin(time * 0.5 + fish.seed) * drift
					target.y += Math.sin(time * 0.4 + fish.seed * 2) * drift * 0.6
					target.z += Math.cos(time * 0.45 + fish.seed * 3) * drift
				}

				// Keep pace with the school, plus a correction toward that place.
				target.sub(fish.position).multiplyScalar(0.8).add(heading)

				if (!species.clearance) {
					for (const giant of giants) {
						for (const { position } of giant.fish) {
							avoid(fish, position, giant.species.clearance ?? 0)
						}
					}
				}
				// The camera arranges its own meetings with the whale.
				if (species.model !== 'Whale') {
					avoid(fish, camera, cameraClearance + species.length * 0.9)
				}

				target.clampLength(0, topSpeed)
				const { velocity } = fish
				const previousYaw = Math.atan2(velocity.x, velocity.z)
				velocity.lerp(target, 1 - Math.exp(-dt * 6))
				fish.position.addScaledVector(velocity, dt)

				const yaw = Math.atan2(velocity.x, velocity.z)
				const turned = Math.atan2(
					Math.sin(yaw - previousYaw),
					Math.cos(yaw - previousYaw)
				)
				const lean = dt > 0 ? clamp((-turned / dt) * 0.35, -0.6, 0.6) : 0
				fish.bank += (lean - fish.bank) * (1 - Math.exp(-dt * 3))

				fish.surge +=
					(shoal.hit - fish.surge) * (1 - Math.exp(-dt * fish.reflex))
				const drive = fish.surge * fish.zest
				fish.effort = idle + drive * 0.9
				fish.phase =
					(fish.phase +
						dt * (species.beat * idle * pace + beats * drive) * Math.PI * 2) %
					(Math.PI * 2)
			}
		}
	}
}
