/** What a set can show. The order matches the picture list in `channels.ts`. */
export const Channel = {
	Webcam: 0,
	Scope: 1,
	Bars: 2,
	TestCard: 3,
	Tunnel: 4,
} as const

export type ChannelId = (typeof Channel)[keyof typeof Channel]

export interface TvSet {
	channel: ChannelId
	/** 0..1, how much static covers the picture; jumps up on a retune. */
	noise: number
	/** 0 (off) to 1 (on), animated so the picture can collapse to a dot. */
	power: number
	on: boolean
	/** Seconds until a scheduled retune or power change happens. */
	retuneIn: number
	nextChannel: ChannelId
	powerIn: number
	nextOn: boolean
}

export interface Beat {
	/** There is meaningful sound. */
	active: boolean
	/** 0..1 strength of a hit this frame, 0 when there is none. */
	hit: number
	/** Without a microphone the sets stay on and surf by themselves. */
	listening: boolean
}

// ---- Tuning ----
/** Hits weaker than this don't change the channel. */
const hitThreshold = 0.4
/** Shortest time between channel changes. */
const flipGap = 0.6
/** Change something at least this often, however even the music. */
const maxFlipGap = 7
/** Seconds between takeovers: [shortest, longest]. */
const takeoverEvery: [number, number] = [9, 16]
const takeoverHit = 0.6
/** Wait at most this long for a big enough hit once a takeover is due. */
const takeoverPatience = 4
const takeoverLasts: [number, number] = [4, 7]
/** Silence before the sets start switching off, and the gap between them. */
const offAfter = 4
const offGap: [number, number] = [0.4, 0.9]
const noiseDecay = 5

const between = ([low, high]: [number, number]) =>
	low + Math.random() * (high - low)

const pick = <T>(items: readonly T[]) =>
	items[Math.floor(Math.random() * items.length)]

const shuffled = <T>(items: readonly T[]) =>
	items
		.map((item) => ({ item, order: Math.random() }))
		.sort((a, b) => a.order - b.order)
		.map(({ item }) => item)

/** Decides what every set shows, and when. */
export class Director {
	sets: TvSet[]
	/** One picture is spread across all the sets. */
	wall = false

	#available: ChannelId[] = Object.values(Channel)
	#sinceFlip = 0
	#silence = 0
	#asleep = false
	#takeoverIn = between(takeoverEvery)
	#takeoverLeft = 0
	#wallIn = Infinity
	#wallNext = false
	/** Takeovers take turns: the same channel on every set, then one big picture. */
	#wallTurn = false

	constructor(count: number) {
		this.sets = Array.from({ length: count }, (_, i) => {
			const channel = this.#available[i % this.#available.length]
			return {
				channel,
				noise: 1,
				power: 1,
				on: true,
				retuneIn: Infinity,
				nextChannel: channel,
				powerIn: Infinity,
				nextOn: true,
			}
		})
	}

	/** Adds or removes a channel, retuning any set left on a removed one. */
	setAvailable(channel: ChannelId, available: boolean) {
		if (this.#available.includes(channel) === available) return
		this.#available = Object.values(Channel).filter((id) =>
			id === channel ? available : this.#available.includes(id)
		)
		if (available) {
			this.#retune(pick(this.sets), channel)
			return
		}
		for (const set of this.sets) {
			if (set.channel === channel || set.nextChannel === channel) {
				this.#retune(set, this.#freshChannel(set))
			}
		}
	}

	update(delta: number, { active, hit, listening }: Beat) {
		this.#sinceFlip += delta
		this.#silence = active || !listening ? 0 : this.#silence + delta

		if (!this.#asleep && this.#silence > offAfter) this.#sleep()
		else if (this.#asleep && this.#silence === 0) this.#wake()

		if (!this.#asleep) this.#direct(delta, hit, listening)
		this.#animate(delta)
	}

	#direct(delta: number, hit: number, listening: boolean) {
		if (this.#takeoverLeft > 0) {
			this.#takeoverLeft -= delta
			if (this.#takeoverLeft <= 0) this.#endTakeover()
			return
		}

		this.#takeoverIn -= delta
		if (
			this.#takeoverIn <= 0 &&
			(hit >= takeoverHit ||
				!listening ||
				this.#takeoverIn <= -takeoverPatience)
		) {
			this.#startTakeover()
			return
		}

		const hitFlip = hit >= hitThreshold && this.#sinceFlip >= flipGap
		if (hitFlip || this.#sinceFlip >= maxFlipGap) {
			const count = hit > 0.75 ? 2 : 1
			for (const set of shuffled(this.sets).slice(0, count)) {
				this.#retune(set, this.#freshChannel(set))
			}
			this.#sinceFlip = 0
		}
	}

	#startTakeover() {
		const channel = pick(this.#available)
		this.#wallNext = this.#wallTurn
		this.#wallTurn = !this.#wallTurn
		this.#wallIn = 0
		this.#takeoverLeft = between(takeoverLasts)
		for (const set of this.sets) this.#retune(set, channel)
	}

	#endTakeover() {
		// Leave the wall all at once, then drift apart one by one
		this.#wallNext = false
		this.#wallIn = 0
		this.#takeoverIn = between(takeoverEvery)
		this.#sinceFlip = 0
		const channels = shuffled(this.#available)
		shuffled(this.sets).forEach((set, i) => {
			if (this.wall) set.noise = 1
			this.#retune(set, channels[i % channels.length], i * 0.12)
		})
	}

	#sleep() {
		this.#asleep = true
		this.#takeoverLeft = 0
		this.#wallNext = false
		let wait = 0
		for (const set of shuffled(this.sets)) {
			set.powerIn = wait
			set.nextOn = false
			wait += between(offGap)
		}
	}

	#wake() {
		this.#asleep = false
		this.#takeoverIn = between(takeoverEvery)
		this.#sinceFlip = 0
		if (this.wall) this.#wallIn = 0
		shuffled(this.sets).forEach((set, i) => {
			set.powerIn = i * 0.08
			set.nextOn = true
			this.#retune(set, this.#freshChannel(set), i * 0.08)
		})
	}

	#retune(set: TvSet, channel: ChannelId, wait = 0) {
		set.nextChannel = channel
		set.retuneIn = wait
	}

	/** A channel other than the set's own, from those showing least. */
	#freshChannel(set: TvSet): ChannelId {
		const others = this.#available.filter((id) => id !== set.channel)
		const showing = (id: ChannelId) =>
			this.sets.filter((other) => other !== set && other.nextChannel === id)
				.length
		const fewest = Math.min(...others.map(showing))
		return pick(others.filter((id) => showing(id) === fewest))
	}

	#animate(delta: number) {
		this.#wallIn -= delta
		if (this.#wallIn <= 0) {
			this.wall = this.#wallNext
			this.#wallIn = Infinity
		}

		for (const set of this.sets) {
			set.noise *= Math.exp(-delta * noiseDecay)

			set.retuneIn -= delta
			if (set.retuneIn <= 0) {
				set.channel = set.nextChannel
				set.noise = 1
				set.retuneIn = Infinity
			}

			set.powerIn -= delta
			if (set.powerIn <= 0) {
				set.on = set.nextOn
				set.powerIn = Infinity
			}

			// Tubes pop on quickly and take a moment to die
			const step = set.on ? delta / 0.2 : -delta / 0.55
			set.power = Math.min(1, Math.max(0, set.power + step))
		}
	}
}
