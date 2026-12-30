/**
 * An air dancer: a fabric tube held up by a fan at its base.
 *
 * Each tube (torso and two arms) is a chain of points simulated with Verlet
 * integration and position constraints. One value, `pressure`, stands for the
 * fan's airflow and drives everything:
 *
 * - Inflation stiffness: each joint straightens with strength proportional to
 *   pressure, so a full tube stands up and an empty one is limp.
 * - Airflow: a push along the tube, strongest near the fan, so the air
 *   streaming out holds it up.
 * - Kinks: now and then the airflow dips and the tube kinks at one height. The
 *   part above it loses its air and folds over, then the surge comes back and
 *   whips it upright.
 * - Arms: smaller tubes at the shoulders, with air rushing out of them, so they
 *   flail.
 *
 * Music surges the fan: bass holds it up, kicks make it leap.
 */

export interface AirInput {
	/** Smoothed bass level, 0..1. */
	bass: number
	/** Kick envelope, 0..1. */
	kick: number
	/** Whether there's meaningful sound. */
	active: boolean
}

export interface TubeManOptions {
	torsoSegments?: number
	torsoLength?: number
	armSegments?: number
	armLength?: number
}

interface Chain {
	count: number
	segment: number
	/** Current positions, packed xyz. Read these to draw the tube. */
	positions: Float32Array
	previous: Float32Array
	/** Per-point straightening strength, refreshed every step. */
	stiffness: Float32Array
}

const createChain = (
	count: number,
	length: number,
	start: [number, number, number],
	direction: [number, number, number]
): Chain => {
	const segment = length / (count - 1)
	const positions = new Float32Array(count * 3)
	for (let i = 0; i < count; i += 1) {
		positions[i * 3] = start[0] + direction[0] * segment * i
		positions[i * 3 + 1] = start[1] + direction[1] * segment * i
		positions[i * 3 + 2] = start[2] + direction[2] * segment * i
	}
	return {
		count,
		segment,
		positions,
		previous: positions.slice(),
		stiffness: new Float32Array(count),
	}
}

/** Eases `current` toward `target`; higher `rate` follows faster. */
const follow = (current: number, target: number, rate: number, dt: number) =>
	current + (target - current) * (1 - Math.exp(-rate * dt))

const clamp = (value: number, min: number, max: number) =>
	Math.min(max, Math.max(min, value))

// ---- Tuning ----

/** Fixed simulation step, for stable behavior at any frame rate. */
const step = 1 / 120
const constraintIterations = 20
const gravity = -7
/** Velocity kept per step: the fabric drags through the air. */
const damping = 0.985

/** Fan pressure with no music, before gusts. */
const basePressure = 0.85
/** Pressure while the airflow dips. */
const dipPressure = 0.1

/** Push along the torso per unit of pressure, at the fan. */
const torsoAirflow = 14
/** Push along the arms per unit of pressure. */
const armAirflow = 14
/** Torso straightening per unit of pressure. */
const torsoStiffness = 0.2
/** Arm straightening per unit of pressure: floppier than the torso. */
const armStiffness = 0.25
/** Sideways buffeting per unit of pressure, growing toward the tips. */
const torsoTurbulence = 3.5
const armTurbulence = 9

export class TubeMan {
	readonly torso: Chain
	readonly leftArm: Chain
	readonly rightArm: Chain

	/** The fan's airflow, roughly 0..1.5. */
	pressure = basePressure

	private readonly shoulder: number
	private time = 0
	private accumulator = 0

	private dipTimer = 2 + Math.random() * 2
	private dipLeft = 0
	private kinkIndex = 0
	/** How kinked the tube is, 0..1. */
	private kink = 0

	/** Random phases, so the buffeting never repeats the same way. */
	private readonly phases = Array.from(
		// Two for gusts, then four per tube at offsets 0, 4 and 8.
		{ length: 14 },
		() => Math.random() * Math.PI * 2
	)

	constructor({
		torsoSegments = 20,
		torsoLength = 5,
		armSegments = 9,
		armLength = 2.4,
	}: TubeManOptions = {}) {
		this.torso = createChain(torsoSegments, torsoLength, [0, 0, 0], [0, 1, 0])
		this.shoulder = torsoSegments - 3

		const shoulderHeight = this.torso.segment * this.shoulder
		const out = Math.SQRT1_2
		this.leftArm = createChain(
			armSegments,
			armLength,
			[0, shoulderHeight, 0],
			[-out, out, 0]
		)
		this.rightArm = createChain(
			armSegments,
			armLength,
			[0, shoulderHeight, 0],
			[out, out, 0]
		)
	}

	update(dt: number, air: AirInput) {
		// Don't try to catch up after a long stall (a hidden tab, say).
		this.accumulator = Math.min(this.accumulator + dt, 0.1)

		while (this.accumulator >= step) {
			this.accumulator -= step
			this.time += step
			this.updateAir(step, air)
			this.simulate()
		}
	}

	private updateAir(dt: number, air: AirInput) {
		// Every few seconds the airflow dips and the tube kinks somewhere in
		// its middle. Dips come a little more often with music.
		this.dipTimer -= dt
		if (this.dipTimer <= 0) {
			const n = this.torso.count
			this.dipLeft = 0.3 + Math.random() * 0.5
			this.kinkIndex = Math.floor(n * (0.3 + Math.random() * 0.4))
			this.dipTimer =
				this.dipLeft + (air.active ? 1.5 : 2.5) + Math.random() * 3
		}
		this.dipLeft = Math.max(0, this.dipLeft - dt)
		const dipping = this.dipLeft > 0

		const [a, b] = this.phases
		const gust =
			0.12 * Math.sin(this.time * 0.7 + a) +
			0.08 * Math.sin(this.time * 1.9 + b)

		const target = dipping
			? dipPressure
			: basePressure + gust + air.bass * 0.35 + air.kick * 0.6

		// Air rushes back in faster than it leaks out.
		this.pressure = follow(
			this.pressure,
			target,
			target > this.pressure ? 9 : 6,
			dt
		)
		// The kink forms fast and lets go slowly, so the whip travels up.
		this.kink = follow(this.kink, dipping ? 1 : 0, dipping ? 14 : 2.5, dt)
	}

	private simulate() {
		const { torso, leftArm, rightArm } = this
		const pressure = clamp(this.pressure, 0, 1.6)

		// Torso stiffness, softened around the kink.
		for (let i = 0; i < torso.count; i += 1) {
			const d = (i - this.kinkIndex) / 1.5
			const soften = 1 - 0.97 * this.kink * Math.exp(-d * d)
			torso.stiffness[i] = torsoStiffness * pressure * soften
		}
		leftArm.stiffness.fill(armStiffness * pressure)
		rightArm.stiffness.fill(armStiffness * pressure)

		this.integrate(torso, torsoAirflow, torsoTurbulence, 0, true)
		this.integrate(leftArm, armAirflow, armTurbulence, 4, false)
		this.integrate(rightArm, armAirflow, armTurbulence, 8, false)

		// Inflation acts once per step; the length and ground constraints are
		// iterated so the fabric doesn't stretch.
		this.pinTorso()
		this.straighten(torso, 0, 1, 0)
		this.attachArms(true)

		for (let iteration = 0; iteration < constraintIterations; iteration += 1) {
			this.pinTorso()
			this.constrainLengths(torso)
			this.attachArms(false)
			this.constrainLengths(leftArm)
			this.constrainLengths(rightArm)
			this.constrainGround(torso)
			this.constrainGround(leftArm)
			this.constrainGround(rightArm)
		}
	}

	/**
	 * Holds each arm's root at the shoulder and aims its first segment
	 * outward and up from the torso. With `inflate` set, straightens the
	 * whole arm along from there.
	 */
	private attachArms(inflate: boolean) {
		const s = this.shoulder * 3
		const tp = this.torso.positions
		// The tube's own up direction at the shoulder.
		let ux = tp[s + 3] - tp[s - 3]
		let uy = tp[s + 4] - tp[s - 2]
		let uz = tp[s + 5] - tp[s - 1]
		const ul = Math.hypot(ux, uy, uz) || 1
		ux /= ul
		uy /= ul
		uz /= ul

		// The body's side direction at the shoulder: start with +x at the fan
		// and carry it up the tube, keeping it perpendicular to each segment.
		// Unlike a fixed world axis, this stays meaningful however the torso
		// bends, so the arms always leave from opposite sides.
		let sx = 1
		let sy = 0
		let sz = 0
		for (let i = 1; i <= this.shoulder; i += 1) {
			const j = i * 3
			let tx = tp[j] - tp[j - 3]
			let ty = tp[j + 1] - tp[j - 2]
			let tz = tp[j + 2] - tp[j - 1]
			const tl = Math.hypot(tx, ty, tz) || 1
			tx /= tl
			ty /= tl
			tz /= tl
			const along = sx * tx + sy * ty + sz * tz
			sx -= tx * along
			sy -= ty * along
			sz -= tz * along
			const sl = Math.hypot(sx, sy, sz) || 1
			sx /= sl
			sy /= sl
			sz /= sl
		}

		for (const [arm, side] of [
			[this.leftArm, -1],
			[this.rightArm, 1],
		] as const) {
			const ap = arm.positions
			ap[0] = tp[s]
			ap[1] = tp[s + 1]
			ap[2] = tp[s + 2]

			// Out to its side and up, relative to the torso.
			const rx = sx * side * 0.75 + ux * 0.66
			const ry = sy * side * 0.75 + uy * 0.66
			const rz = sz * side * 0.75 + uz * 0.66

			if (inflate) {
				this.straighten(arm, rx, ry, rz)
			} else {
				// The air holds the arm's root firmly in place, so the rest of
				// the arm can't drag it round to the other side.
				const k = clamp(this.pressure * 0.3, 0, 0.5)
				const rl = Math.hypot(rx, ry, rz) || 1
				const length = arm.segment / rl
				ap[3] += (ap[0] + rx * length - ap[3]) * k
				ap[4] += (ap[1] + ry * length - ap[4]) * k
				ap[5] += (ap[2] + rz * length - ap[5]) * k
			}
		}
	}

	private integrate(
		chain: Chain,
		airflow: number,
		turbulence: number,
		phaseOffset: number,
		isTorso: boolean
	) {
		const { positions: p, previous: q, count } = chain
		const pressure = clamp(this.pressure, 0, 1.6)
		const t = this.time
		const ph = this.phases
		const h2 = step * step

		for (let i = 1; i < count; i += 1) {
			const j = i * 3
			const along = i / (count - 1)

			// Direction of the tube at this point.
			let tx = p[j] - p[j - 3]
			let ty = p[j + 1] - p[j - 2]
			let tz = p[j + 2] - p[j - 1]
			const tl = Math.hypot(tx, ty, tz) || 1
			tx /= tl
			ty /= tl
			tz /= tl

			// Air streams along the tube, weakening as it goes. Above a kink
			// it's mostly blocked.
			let flow = airflow * pressure * (1 - 0.45 * along)
			if (isTorso && i > this.kinkIndex) flow *= 1 - 0.85 * this.kink

			// Buffeting: two sines per axis that change slowly along the tube,
			// so it bends in long arcs rather than wiggling like a snake.
			const gust = turbulence * pressure * along
			const bx =
				Math.sin(t * 2.3 + ph[2 + phaseOffset] - along * 1.5) +
				0.4 * Math.sin(t * 3.7 + ph[3 + phaseOffset] + along * 2)
			const bz =
				Math.sin(t * 1.9 + ph[4 + phaseOffset] - along * 1.3) +
				0.4 * Math.sin(t * 3.3 + ph[5 + phaseOffset] + along * 1.8)

			const ax = tx * flow + bx * gust
			const ay = ty * flow + gravity
			const az = tz * flow + bz * gust

			for (let k = 0; k < 3; k += 1) {
				const velocity = (p[j + k] - q[j + k]) * damping
				q[j + k] = p[j + k]
				p[j + k] += velocity + (k === 0 ? ax : k === 1 ? ay : az) * h2
			}
		}
	}

	/** The fan holds the bottom of the tube upright. */
	private pinTorso() {
		const p = this.torso.positions
		const s = this.torso.segment
		p[0] = 0
		p[1] = 0
		p[2] = 0
		p[3] = 0
		p[4] = s
		p[5] = 0
	}

	/**
	 * Inflation: nudges each point toward where it would be if the tube
	 * carried straight on from the segment below. The first segment aims
	 * along (rx, ry, rz).
	 */
	private straighten(chain: Chain, rx: number, ry: number, rz: number) {
		const { positions: p, stiffness, count, segment } = chain
		const rl = Math.hypot(rx, ry, rz) || 1

		for (let i = 0; i < count - 1; i += 1) {
			const j = i * 3
			let dx: number
			let dy: number
			let dz: number
			if (i === 0) {
				dx = rx / rl
				dy = ry / rl
				dz = rz / rl
			} else {
				dx = p[j] - p[j - 3]
				dy = p[j + 1] - p[j - 2]
				dz = p[j + 2] - p[j - 1]
				const dl = Math.hypot(dx, dy, dz) || 1
				dx /= dl
				dy /= dl
				dz /= dl
			}
			const k = stiffness[i]
			p[j + 3] += (p[j] + dx * segment - p[j + 3]) * k
			p[j + 4] += (p[j + 1] + dy * segment - p[j + 4]) * k
			p[j + 5] += (p[j + 2] + dz * segment - p[j + 5]) * k
		}
	}

	/** Fabric doesn't stretch: keep every segment its rest length. */
	private constrainLengths(chain: Chain) {
		const { positions: p, count, segment } = chain
		for (let i = 0; i < count - 1; i += 1) {
			const j = i * 3
			const dx = p[j + 3] - p[j]
			const dy = p[j + 4] - p[j + 1]
			const dz = p[j + 5] - p[j + 2]
			const length = Math.hypot(dx, dy, dz) || 1
			const error = (length - segment) / length
			// The root of each chain is held by the fan or the shoulder.
			const share = i === 0 ? 1 : 0.5
			if (i > 0) {
				p[j] += dx * error * share
				p[j + 1] += dy * error * share
				p[j + 2] += dz * error * share
			}
			p[j + 3] -= dx * error * share
			p[j + 4] -= dy * error * share
			p[j + 5] -= dz * error * share
		}
	}

	private constrainGround(chain: Chain) {
		const p = chain.positions
		for (let i = 1; i < chain.count; i += 1) {
			if (p[i * 3 + 1] < 0.2) p[i * 3 + 1] = 0.2
		}
	}
}
