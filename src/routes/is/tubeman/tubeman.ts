/**
 * An air dancer: a fabric tube held up by a fan at its base.
 *
 * The model follows what's been measured on real ones ("sky dancers", Cros et
 * al.) and on flexible pipes carrying fluid (Païdoussis):
 *
 * - An inflated tube is nearly rigid. It doesn't bend in smooth curves; it
 *   stays straight and folds sharply where it buckles.
 * - Real ones are intermittent. They stand calm and upright, then burst into
 *   a collapse: the tube buckles, the part above loses its air and drops,
 *   pressure builds below the fold until it pops open, and the tube refills
 *   from the bottom up and springs upright again. More air doesn't make the
 *   bursts longer, it makes the calm spells between them shorter.
 * - Air leaving an open end pushes back along the tube's own tip direction (a
 *   "follower force"). That makes a flexible tube flutter by itself, "pipe
 *   whip", and it's what makes the arms flail.
 *
 * Each tube (torso and two arms) is a chain of points simulated with Verlet
 * integration and position constraints, with air tracked per point: it fills
 * from the fan upward and drains from anywhere it's cut off. Drag is mostly
 * sideways and grows with speed, as for a light sail of fabric.
 *
 * The music drives the fan: loudness sets its speed and shortens the calm
 * spells, kicks surge it and snares set off a collapse.
 */

export interface AirInput {
	/** Smoothed bass level, 0..1. */
	bass: number
	/** Kick envelope, 0..1. */
	kick: number
	/** Overall loudness, 0..1. */
	energy: number
	/** A kick drum hit this frame. */
	kickOnset: boolean
	/** A snare hit this frame. */
	snareOnset: boolean
	/** Whether there's meaningful sound. */
	active: boolean
}

export interface TubeManOptions {
	torsoSegments?: number
	torsoLength?: number
	/** Thickness of the body, for drawing and collisions. */
	torsoRadius?: number
	armSegments?: number
	armLength?: number
	/** Thickness of the arms, for drawing and collisions. */
	armRadius?: number
}

interface TubeSettings {
	/** Straightening per unit of inflation squared. */
	stiffness: number
	/** Push along the tube per unit of inflation, at its root. */
	airflow: number
	/** Random sideways buffeting, growing toward the tip. */
	turbulence: number
	/** How fast the buffeting changes, per second. */
	noiseRate: number
	/** Fraction of its air each point loses per second. */
	leak: number
	/**
	 * Push back along the tip from the air jetting out of the open end, per
	 * unit of inflation.
	 */
	thrust: number
	/** Average calm spell between collapses in silence, simulated seconds. */
	calmQuiet: number
	/** Average calm spell at full loudness. */
	calmLoud: number
	/** Where along the tube it buckles in a collapse, as fractions 0..1. */
	foldFrom: number
	foldTo: number
	/** How fast pressure below a fold pushes it open, per unit over half full. */
	openRate: number
	/** Air drag, relative to the body's: light fabric is slowed more. */
	drag: number
	/** Number of noise sources spread along the tube. */
	noiseNodes: number
	/**
	 * The extra bend, in radians, that a fully inflated section takes before
	 * it folds, on top of `creaseAngleEmpty`.
	 */
	foldResistance: number
}

export interface Chain {
	readonly count: number
	readonly segment: number
	/** Simulated positions, packed xyz. */
	readonly positions: Float32Array
	readonly previous: Float32Array
	/** How full of air each point is: 0 is empty, 1 is fully inflated. */
	readonly inflation: Float32Array
	/**
	 * Positions to draw, packed xyz: blended between the last two simulation
	 * steps, so motion stays smooth however slowly the simulation runs.
	 */
	readonly display: Float32Array
	/** Inflation to draw, blended the same way. */
	readonly displayInflation: Float32Array
	/** Positions and inflation at the start of the latest step. */
	readonly lastPositions: Float32Array
	readonly lastInflation: Float32Array
	/** Per-point straightening strength, refreshed every step. */
	readonly stiffness: Float32Array
	readonly settings: TubeSettings
	/** Random buffeting per noise source, packed xyz. */
	readonly noise: Float32Array
	/** The random drift that `noise` smoothly follows. */
	readonly noiseDrift: Float32Array
	/** The point where the fabric has folded shut, or -1. */
	crease: number
	/** How far pressure has pushed the fold open, 0..1. */
	creaseOpen: number
	/** The side the fold buckles toward, a horizontal unit vector. */
	foldX: number
	foldZ: number
	/** Seconds before the tube can fold again. */
	creaseCooldown: number
	/** Simulated seconds until its next collapse. */
	calmLeft: number
}

const createChain = (
	count: number,
	length: number,
	start: [number, number, number],
	direction: [number, number, number],
	settings: TubeSettings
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
		inflation: new Float32Array(count).fill(1),
		display: positions.slice(),
		displayInflation: new Float32Array(count).fill(1),
		lastPositions: positions.slice(),
		lastInflation: new Float32Array(count).fill(1),
		stiffness: new Float32Array(count),
		settings,
		noise: new Float32Array(settings.noiseNodes * 3),
		noiseDrift: new Float32Array(settings.noiseNodes * 3),
		crease: -1,
		creaseOpen: 0,
		foldX: 1,
		foldZ: 0,
		creaseCooldown: 0,
		calmLeft: settings.calmQuiet * Math.random(),
	}
}

/** Eases `current` toward `target`; higher `rate` follows faster. */
const follow = (current: number, target: number, rate: number, dt: number) =>
	current + (target - current) * (1 - Math.exp(-rate * dt))

const clamp = (value: number, min: number, max: number) =>
	Math.min(max, Math.max(min, value))

/** Writes `a + (b - a) * t` into `out`, element by element. */
const lerpInto = (
	out: Float32Array,
	a: Float32Array,
	b: Float32Array,
	t: number
) => {
	for (let i = 0; i < out.length; i += 1) out[i] = a[i] + (b[i] - a[i]) * t
}

/** A standard normal random number. */
const gaussian = () =>
	Math.sqrt(-2 * Math.log(1 - Math.random())) *
	Math.cos(2 * Math.PI * Math.random())

// ---- Tuning ----

/** Fixed simulation step, for stable behavior at any frame rate. */
const step = 1 / 120
/** Simulated seconds per real second: below 1 slows his movement down. */
const timeScale = 0.75
/** Speed during the occasional slow-motion spells, relative to normal. */
const slowMotionSpeed = 0.25
/** Real seconds between slow-motion spells, as a random range. */
const slowMotionGap: [number, number] = [8, 18]
const constraintIterations = 20
const gravity = -9.8

/** Sideways drag: a linear part plus a part that grows with speed. */
const sideDrag = 0.8
const sideDragQuadratic = 0.35
/** Drag along the tube, which slides through the air easily. */
const lengthDrag = 0.2

/** Fan pressure in silence. Enough to stand, a bit saggy. */
const quietPressure = 0.8
/** Fan pressure at full loudness. */
const loudPressure = 1.1
/** Chance that a tube man answers any one snare. */
const snareChance = 0.6
/** Longest delay, in seconds, before a tube man answers a snare. */
const snareDelay = 0.25
/** Fan pressure for the moment the air cuts out on a snare. */
const dipPressure = 0.35

/** How fast air flows up into an emptier section, per second. */
const fillRate = 45
/** How fast air escapes from a section that's cut off, per second. */
const drainRate = 12
/** Bend over four segments at which empty fabric folds, in radians. */
const creaseAngleEmpty = (45 * Math.PI) / 180
/**
 * How much of each straightening move is kept out of the velocity, 0..1.
 * Higher is more damped: bends settle instead of springing back and forth.
 */
const bendDamping = 0.5
/**
 * How close two parts of the fabric can get, as a fraction of their combined
 * radii. Slightly under 1, since slack fabric squashes a little.
 */
const collisionReach = 0.9
/** How much of a collision push is kept out of the velocity, 0..1. */
const collisionDamping = 0.8
/** Stiffness of the collar at the fan, relative to the rest of the body. */
const baseFlex = 0.2
/** Sideways pull on an emptying section toward the side it folded. */
const foldPull = 18

const torsoSettings: TubeSettings = {
	// Firm when full, but the whole body still sways and bends.
	stiffness: 0.3,
	airflow: 6,
	turbulence: 1.2,
	noiseRate: 0.6,
	thrust: 0,
	drag: 1,
	leak: 0.15,
	noiseNodes: 5,
	// Only folds where it's lost air: buckling is set off by the bursts.
	foldResistance: (130 * Math.PI) / 180,
	calmQuiet: 4,
	calmLoud: 1.8,
	foldFrom: 0.12,
	foldTo: 0.6,
	openRate: 3,
}

// The arms go through the same cycle as the body, a little faster: rise,
// whip over, kink near the shoulder and drop, refill, rise again.
const armSettings: TubeSettings = {
	stiffness: 0.2,
	airflow: 8,
	turbulence: 1.5,
	noiseRate: 1.2,
	thrust: 3,
	// Light fabric: drag slows the swings down.
	drag: 4,
	leak: 0.3,
	noiseNodes: 3,
	foldResistance: (130 * Math.PI) / 180,
	calmQuiet: 4,
	calmLoud: 2,
	foldFrom: 0.1,
	foldTo: 0.45,
	openRate: 3.5,
}

export class TubeMan {
	readonly torso: Chain
	readonly leftArm: Chain
	readonly rightArm: Chain

	/** The fan's airflow, roughly 0..1.5. */
	pressure = quietPressure

	readonly torsoRadius: number
	readonly armRadius: number

	private readonly shoulder: number
	/**
	 * Pairs of points that can collide, packed as (tube, point, tube, point)
	 * with tubes numbered torso 0, left arm 1, right arm 2. Points that sit
	 * together naturally, such as neighbors along a tube or around the
	 * shoulder joint, are left out.
	 */
	private readonly collisionPairs: Int16Array
	/** Scratch output of `frameAt`. */
	private readonly frame = new Float32Array(6)
	private accumulator = 0

	/** Current playback speed, relative to normal: eased during slow motion. */
	speed = 1
	private slowMotionIn =
		slowMotionGap[0] + Math.random() * (slowMotionGap[1] - slowMotionGap[0])
	private slowMotionLeft = 0

	private surge = 0
	private dipLeft = 0
	private snareCooldown = 0
	/** Seconds until a heard snare takes effect, or -1 for none pending. */
	private snareIn = -1
	private fanGust = 0
	private energy = 0

	constructor({
		torsoSegments = 20,
		torsoLength = 5,
		torsoRadius = 0.3,
		armSegments = 9,
		armLength = 2.4,
		armRadius = 0.21,
	}: TubeManOptions = {}) {
		this.torsoRadius = torsoRadius
		this.armRadius = armRadius
		this.torso = createChain(
			torsoSegments,
			torsoLength,
			[0, 0, 0],
			[0, 1, 0],
			torsoSettings
		)
		this.shoulder = Math.round((torsoSegments - 1) * 0.68)

		const shoulderHeight = this.torso.segment * this.shoulder
		const out = Math.SQRT1_2
		this.leftArm = createChain(
			armSegments,
			armLength,
			[0, shoulderHeight, 0],
			[-out, out, 0],
			armSettings
		)
		this.rightArm = createChain(
			armSegments,
			armLength,
			[0, shoulderHeight, 0],
			[out, out, 0],
			armSettings
		)
		this.collisionPairs = this.findCollisionPairs()
	}

	private findCollisionPairs() {
		const tubes = [this.torso, this.leftArm, this.rightArm]
		const radii = [this.torsoRadius, this.armRadius, this.armRadius]
		const pairs: number[] = []
		for (let a = 0; a < 3; a += 1) {
			for (let b = a; b < 3; b += 1) {
				const ta = tubes[a]
				const tb = tubes[b]
				const reach = (radii[a] + radii[b]) * collisionReach
				for (let i = 0; i < ta.count; i += 1) {
					for (let j = a === b ? i + 1 : 0; j < tb.count; j += 1) {
						// How far apart the two points are along the fabric. Points
						// closer than this naturally touch, so they're left alone.
						let along: number
						if (a === b) {
							along = (j - i) * ta.segment
						} else if (a === 0) {
							// Body and arm: through the shoulder. The first stretch of
							// arm lies against the side of the head.
							const fromShoulder = Math.abs(i - this.shoulder)
							if (j <= 2 && fromShoulder <= 4) continue
							along = j * tb.segment + fromShoulder * ta.segment
						} else {
							// The two arms meet at the shoulder.
							along = (i + j) * ta.segment
						}
						if (along < reach * 1.5) continue
						pairs.push(a, i, b, j)
					}
				}
			}
		}
		return new Int16Array(pairs)
	}

	/**
	 * Pushes apart any two parts of the fabric that overlap, so the tube can't
	 * fold through itself and the arms can't pass through the body.
	 */
	private collide() {
		const tubes = [this.torso, this.leftArm, this.rightArm]
		const radii = [this.torsoRadius, this.armRadius, this.armRadius]
		const pairs = this.collisionPairs
		for (let k = 0; k < pairs.length; k += 4) {
			const a = pairs[k]
			const i = pairs[k + 1]
			const b = pairs[k + 2]
			const j = pairs[k + 3]
			const p = tubes[a].positions
			const q = tubes[b].positions
			const pi = i * 3
			const qj = j * 3
			const dx = q[qj] - p[pi]
			const dy = q[qj + 1] - p[pi + 1]
			const dz = q[qj + 2] - p[pi + 2]
			const reach = (radii[a] + radii[b]) * collisionReach
			const d2 = dx * dx + dy * dy + dz * dz
			if (d2 >= reach * reach || d2 < 1e-12) continue

			// The fan holds the bottom of the body and the shoulders hold each
			// arm's root, so those don't move.
			const wa = (a === 0 ? i <= 1 : i === 0) ? 0 : 1
			const wb = (b === 0 ? j <= 1 : j === 0) ? 0 : 1
			if (wa + wb === 0) continue

			const d = Math.sqrt(d2)
			const push = (reach - d) / d / (wa + wb)
			const pa = tubes[a].previous
			const pb = tubes[b].previous
			for (let c = 0; c < 3; c += 1) {
				const delta = (c === 0 ? dx : c === 1 ? dy : dz) * push
				// Fabric doesn't bounce off itself: move the previous position
				// along too, so the push adds little speed.
				p[pi + c] -= delta * wa
				pa[pi + c] -= delta * wa * collisionDamping
				q[qj + c] += delta * wb
				pb[qj + c] += delta * wb * collisionDamping
			}
		}
	}

	update(dt: number, air: AirInput) {
		const frame = Math.min(dt, 0.1)
		// The fan reacts in real time so it stays on the beat; the tube
		// itself runs at `timeScale`, or slower during slow motion.
		this.updateFan(frame, air)
		this.updateSlowMotion(frame)

		// Don't try to catch up after a long stall (a hidden tab, say).
		this.accumulator = Math.min(
			this.accumulator + dt * timeScale * this.speed,
			0.1
		)
		const chains = [this.torso, this.leftArm, this.rightArm]
		while (this.accumulator >= step) {
			this.accumulator -= step
			for (const chain of chains) {
				chain.lastPositions.set(chain.positions)
				chain.lastInflation.set(chain.inflation)
			}
			this.simulate()
		}

		// Draw part way from the last step to the current one, by how far
		// real time has got toward the next step.
		const blend = this.accumulator / step
		for (const chain of chains) {
			lerpInto(chain.display, chain.lastPositions, chain.positions, blend)
			lerpInto(
				chain.displayInflation,
				chain.lastInflation,
				chain.inflation,
				blend
			)
		}
	}

	/**
	 * Every so often, eases down into slow motion for a few seconds and then
	 * back up to normal speed.
	 */
	private updateSlowMotion(dt: number) {
		this.slowMotionIn -= dt
		if (this.slowMotionIn <= 0) {
			this.slowMotionLeft = 2.5 + Math.random() * 2
			this.slowMotionIn =
				this.slowMotionLeft +
				slowMotionGap[0] +
				Math.random() * (slowMotionGap[1] - slowMotionGap[0])
		}
		this.slowMotionLeft = Math.max(0, this.slowMotionLeft - dt)

		const target = this.slowMotionLeft > 0 ? slowMotionSpeed : 1
		// Settles in about half a second going down, a second coming back.
		this.speed = follow(this.speed, target, target < this.speed ? 6 : 3, dt)
	}

	private updateFan(dt: number, air: AirInput) {
		this.snareCooldown = Math.max(0, this.snareCooldown - dt)
		this.dipLeft = Math.max(0, this.dipLeft - dt)

		// Snares cut the air for a moment and fold the torso over. Each tube
		// man only answers some of them, a beat late by his own amount, so a
		// crowd of them doesn't drop in unison.
		if (
			air.active &&
			air.snareOnset &&
			this.snareCooldown <= 0 &&
			this.snareIn < 0 &&
			Math.random() < snareChance
		) {
			this.snareIn = Math.random() * snareDelay
		}
		if (this.snareIn >= 0) {
			this.snareIn -= dt
			if (this.snareIn < 0) {
				this.collapse(this.torso)
				this.dipLeft = 0.12
				this.snareCooldown = 1.2 + Math.random() * 1
			}
		}

		this.energy = air.active ? air.energy : 0

		// Kicks blast a surge of air up the tube.
		if (air.kickOnset) this.surge = 1
		this.surge *= Math.exp(-dt * 5)

		// The fan never blows perfectly evenly.
		const decay = Math.exp(-dt * 0.8)
		this.fanGust =
			this.fanGust * decay + Math.sqrt(1 - decay * decay) * gaussian()

		// Loudness is the fan speed: quiet lets him sag, loud holds him up.
		const fan = quietPressure + (loudPressure - quietPressure) * air.energy
		const target =
			this.dipLeft > 0
				? dipPressure
				: fan +
					this.fanGust * 0.07 +
					air.bass * 0.15 +
					air.kick * 0.15 +
					this.surge * 0.35

		this.pressure = follow(
			this.pressure,
			target,
			target > this.pressure ? 14 : 8,
			dt
		)
	}

	private simulate() {
		const { torso, leftArm, rightArm } = this

		// Calm spells end in a collapse at random, sooner the louder it is.
		// Snares can collapse the body early (see updateFan).
		for (const chain of [torso, leftArm, rightArm]) {
			if (chain.crease >= 0 || chain.creaseCooldown > 0) continue
			chain.calmLeft -= step
			if (chain.calmLeft > 0) continue
			this.collapse(chain)
			const { calmQuiet, calmLoud } = chain.settings
			const mean = calmQuiet + (calmLoud - calmQuiet) * this.energy
			// Exponentially distributed, so they don't come like clockwork.
			chain.calmLeft = -mean * Math.log(1 - Math.random() * 0.95)
		}

		const fan = clamp(this.pressure, 0, 1.4)
		this.inflate(torso, fan)
		const shoulderAir = torso.inflation[this.shoulder]
		this.inflate(leftArm, shoulderAir)
		this.inflate(rightArm, shoulderAir)

		for (const chain of [torso, leftArm, rightArm]) {
			this.updateCrease(chain)
			this.updateNoise(chain)
			this.updateStiffness(chain)
			this.integrate(chain)
		}

		// Inflation acts once per step; the length and ground constraints are
		// iterated so the fabric doesn't stretch.
		this.pinTorso()
		this.straighten(torso, 0, 1, 0)
		this.attachArms(true)

		for (let iteration = 0; iteration < constraintIterations; iteration += 1) {
			if (iteration % 4 === 0) this.collide()
			this.pinTorso()
			this.constrainLengths(torso)
			this.attachArms(false)
			// The arms whip hardest, so they get an extra pass.
			this.constrainLengths(leftArm)
			this.constrainLengths(rightArm)
			this.constrainLengths(leftArm)
			this.constrainLengths(rightArm)
			this.constrainGround(torso)
			this.constrainGround(leftArm)
			this.constrainGround(rightArm)
		}
	}

	/** Buckles a tube somewhere in its usual range. */
	private collapse(chain: Chain) {
		const { foldFrom, foldTo } = chain.settings
		const at = foldFrom + Math.random() * (foldTo - foldFrom)
		this.fold(chain, Math.max(1, Math.round((chain.count - 1) * at)))
	}

	/**
	 * Folds a tube shut at `index`, unless it's already folded. The fabric
	 * buckles to one side, and the part above falls that way as it empties.
	 */
	private fold(chain: Chain, index: number) {
		if (chain.crease >= 0) return
		chain.crease = index
		chain.creaseOpen = 0

		// Buckle toward the way the tube is already leaning, if it is.
		const p = chain.positions
		const top = (chain.count - 1) * 3
		const at = index * 3
		let lx = p[top] - p[at]
		let lz = p[top + 2] - p[at + 2]
		const lean = Math.hypot(lx, lz)
		if (lean < 0.1) {
			const angle = Math.random() * Math.PI * 2
			lx = Math.cos(angle)
			lz = Math.sin(angle)
		} else {
			lx /= lean
			lz /= lean
		}
		chain.foldX = lx
		chain.foldZ = lz
	}

	/**
	 * Moves air up the tube from `source` at its root. Each point fills from
	 * the one below; everything above a fold drains.
	 */
	private inflate(chain: Chain, source: number) {
		const { inflation: inf, count, crease, settings } = chain
		const fill = 1 - Math.exp(-fillRate * step)
		const drain = 1 - Math.exp(-drainRate * step)
		const leak = settings.leak * step

		inf[0] = source
		// Top down, so each point reads the one below from the last step and
		// the air takes time to travel.
		for (let i = count - 1; i >= 1; i -= 1) {
			if (crease >= 0 && i > crease) {
				// Cut off by a fold: the whole section empties out of the
				// open end together.
				inf[i] -= inf[i] * drain
				continue
			}
			const inflow = inf[i - 1]
			inf[i] += (inflow - inf[i]) * (inflow > inf[i] ? fill : drain)
			inf[i] -= inf[i] * leak
		}
	}

	/**
	 * Opens an existing fold as pressure builds below it, or looks for a
	 * bend sharp enough, for how full the tube is there, to fold.
	 */
	private updateCrease(chain: Chain) {
		const { positions: p, inflation: inf, count } = chain
		chain.creaseCooldown = Math.max(0, chain.creaseCooldown - step)

		if (chain.crease >= 0) {
			const below = inf[chain.crease]
			chain.creaseOpen +=
				step * chain.settings.openRate * Math.max(0, below - 0.5)
			if (chain.creaseOpen >= 1) {
				chain.crease = -1
				chain.creaseOpen = 0
				chain.creaseCooldown = 0.5
			}
			return
		}
		if (chain.creaseCooldown > 0) return

		// The bend over two segments either side of each point.
		let worst = 0
		let worstIndex = -1
		for (let i = 2; i < count - 2; i += 1) {
			const a = (i - 2) * 3
			const b = i * 3
			const c = (i + 2) * 3
			const ux = p[b] - p[a]
			const uy = p[b + 1] - p[a + 1]
			const uz = p[b + 2] - p[a + 2]
			const vx = p[c] - p[b]
			const vy = p[c + 1] - p[b + 1]
			const vz = p[c + 2] - p[b + 2]
			const cos =
				(ux * vx + uy * vy + uz * vz) /
				(Math.hypot(ux, uy, uz) * Math.hypot(vx, vy, vz) || 1)
			const angle = Math.acos(clamp(cos, -1, 1))
			const limit =
				creaseAngleEmpty + chain.settings.foldResistance * clamp(inf[i], 0, 1)
			const over = angle - limit
			if (over > worst) {
				worst = over
				worstIndex = i
			}
		}
		if (worstIndex >= 0) this.fold(chain, worstIndex)
	}

	/** Random buffeting that changes smoothly: one value per noise source. */
	private updateNoise(chain: Chain) {
		const { noise, noiseDrift, settings } = chain
		const decay = Math.exp(-settings.noiseRate * step)
		const kick = Math.sqrt(1 - decay * decay)
		const smooth = 1 - decay
		for (let k = 0; k < noise.length; k += 1) {
			// A random walk that drifts back to zero is jagged at every
			// timescale, so the buffeting follows it through a second filter
			// and only the slow gusts are left. The 1.6 roughly restores the
			// size the filter takes off.
			noiseDrift[k] = noiseDrift[k] * decay + kick * gaussian()
			noise[k] += (noiseDrift[k] * 1.6 - noise[k]) * smooth
		}
	}

	/** Full sections are firm; a fold is almost free to bend. */
	private updateStiffness(chain: Chain) {
		const { inflation: inf, stiffness, count, crease, creaseOpen } = chain
		const scale = chain.settings.stiffness
		for (let i = 0; i < count; i += 1) {
			const full = clamp(inf[i], 0, 1.3)
			let k = scale * full * full
			// A fold is a few joints wide, so it bends in a curve, not a hinge.
			if (crease >= 0) {
				const d = (i - crease) / 1.5
				const shut = 1 - creaseOpen ** 3
				k *= 1 - 0.97 * shut * Math.exp(-d * d)
			}
			stiffness[i] = clamp(k, 0, 0.45)
		}

		// The body rocks from the fabric collar at the fan, so the whole
		// tube sways, not just the top.
		if (chain === this.torso) {
			stiffness[1] *= baseFlex
			stiffness[2] *= 0.5 + 0.5 * baseFlex
		}
	}

	private integrate(chain: Chain) {
		const { positions: p, previous: q, inflation: inf, count, noise } = chain
		const { airflow, turbulence, noiseNodes, thrust, drag } = chain.settings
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

			// Air streaming through a full section pushes it along itself.
			const flow = airflow * inf[i] * (1 - 0.45 * along)

			// Buffeting, blended between the nearest noise sources. Even empty
			// fabric flaps; it reaches all the way down, growing toward the tip.
			const at = along * (noiseNodes - 1)
			const n0 = Math.min(Math.floor(at), noiseNodes - 2)
			const f = at - n0
			const a0 = n0 * 3
			const a1 = a0 + 3
			const gust = turbulence * (0.3 + inf[i]) * (0.5 + 0.5 * along)
			const bx = noise[a0] + (noise[a1] - noise[a0]) * f
			const by = noise[a0 + 1] + (noise[a1 + 1] - noise[a0 + 1]) * f
			const bz = noise[a0 + 2] + (noise[a1 + 2] - noise[a0 + 2]) * f

			// Above a fold, the emptying fabric falls toward the folded side.
			let fx = 0
			let fz = 0
			if (chain.crease >= 0 && i > chain.crease) {
				const slack = foldPull * (1 - Math.min(inf[i], 1))
				fx = chain.foldX * slack
				fz = chain.foldZ * slack
			}

			// The jet out of the open end pushes the tip back along itself.
			const push = i === count - 1 ? flow - thrust * inf[i] : flow

			const ax = tx * push + bx * gust + fx
			const ay = ty * push + by * gust * 0.3 + gravity
			const az = tz * push + bz * gust + fz

			// Drag: split the velocity into along the tube and across it.
			let vx = (p[j] - q[j]) / step
			let vy = (p[j + 1] - q[j + 1]) / step
			let vz = (p[j + 2] - q[j + 2]) / step
			const va = vx * tx + vy * ty + vz * tz
			let nx = vx - tx * va
			let ny = vy - ty * va
			let nz = vz - tz * va
			const across =
				1 /
				(1 +
					(sideDrag + sideDragQuadratic * Math.hypot(nx, ny, nz)) * drag * step)
			nx *= across
			ny *= across
			nz *= across
			const lengthwise = va / (1 + lengthDrag * step)
			vx = tx * lengthwise + nx
			vy = ty * lengthwise + ny
			vz = tz * lengthwise + nz

			q[j] = p[j]
			q[j + 1] = p[j + 1]
			q[j + 2] = p[j + 2]
			p[j] += vx * step + ax * h2
			p[j + 1] += vy * step + ay * h2
			p[j + 2] += vz * step + az * h2
		}
	}

	/**
	 * The torso's orientation at a point, written to `frame` as up xyz then
	 * side xyz (both unit length). Up runs along the tube. Side starts as +x
	 * at the fan and is carried up the tube, kept perpendicular to each
	 * segment, so unlike a fixed world axis it stays meaningful however the
	 * torso bends. Front is side × up. Pass `torso.display` as `tp` to get it
	 * for drawing.
	 */
	frameAt(index: number, tp = this.torso.positions) {
		const n = this.torso.count
		const a = Math.max(index - 1, 0) * 3
		const b = Math.min(index + 1, n - 1) * 3
		let ux = tp[b] - tp[a]
		let uy = tp[b + 1] - tp[a + 1]
		let uz = tp[b + 2] - tp[a + 2]
		const ul = Math.hypot(ux, uy, uz) || 1
		ux /= ul
		uy /= ul
		uz /= ul

		let sx = 1
		let sy = 0
		let sz = 0
		for (let i = 1; i <= index; i += 1) {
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
		}
		// Square it up with the local up direction.
		const along = sx * ux + sy * uy + sz * uz
		sx -= ux * along
		sy -= uy * along
		sz -= uz * along
		const sl = Math.hypot(sx, sy, sz) || 1

		const f = this.frame
		f[0] = ux
		f[1] = uy
		f[2] = uz
		f[3] = sx / sl
		f[4] = sy / sl
		f[5] = sz / sl
		return f
	}

	/**
	 * Holds each arm's root at the shoulder and aims its first segment
	 * outward and up from the torso. With `inflate` set, straightens the
	 * whole arm along from there.
	 */
	private attachArms(inflate: boolean) {
		const s = this.shoulder * 3
		const tp = this.torso.positions
		const f = this.frameAt(this.shoulder)
		const ux = f[0]
		const uy = f[1]
		const uz = f[2]
		const sx = f[3]
		const sy = f[4]
		const sz = f[5]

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
				const k = clamp(arm.inflation[1] * 0.08, 0, 0.12)
				const rl = Math.hypot(rx, ry, rz) || 1
				const length = arm.segment / rl
				ap[3] += (ap[0] + rx * length - ap[3]) * k
				ap[4] += (ap[1] + ry * length - ap[4]) * k
				ap[5] += (ap[2] + rz * length - ap[5]) * k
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
		const { positions: p, previous: q, stiffness, count, segment } = chain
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
			const cx = (p[j] + dx * segment - p[j + 3]) * k
			const cy = (p[j + 1] + dy * segment - p[j + 4]) * k
			const cz = (p[j + 2] + dz * segment - p[j + 5]) * k
			p[j + 3] += cx
			p[j + 4] += cy
			p[j + 5] += cz
			// Fabric in air doesn't ring like a spring: move the previous
			// position along too, so most of the correction adds no speed.
			q[j + 3] += cx * bendDamping
			q[j + 4] += cy * bendDamping
			q[j + 5] += cz * bendDamping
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
