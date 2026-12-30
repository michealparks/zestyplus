/** What a set can show. The order matches the picture list in `channels.ts`. */
export const Channel = {
	Webcam: 0,
	Scope: 1,
	Bars: 2,
	TestCard: 3,
	Tunnel: 4,
	Eye: 5,
	Pong: 6,
	Plasma: 7,
	Radar: 8,
	StandBy: 9,
	NewYear: 10,
} as const

export type ChannelId = (typeof Channel)[keyof typeof Channel]

/** Treats that turn up now and then, and stay on a while when they do. */
const rareChannels: ReadonlySet<ChannelId> = new Set([
	Channel.Eye,
	Channel.Pong,
	Channel.Plasma,
	Channel.Radar,
	Channel.StandBy,
	Channel.NewYear,
])

/** The rare channel's pretend New Year: seconds counted, then of fireworks. */
const countdownFrom = 10
const countdownParty = 5
const countdownLength = countdownFrom + countdownParty

export interface TvSet {
	channel: ChannelId
	/** Tells apart sets on the same channel; 0 while they should all match. */
	variant: number
	nextVariant: number
	/** Seconds before a hit may change the channel. */
	hold: number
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
	/**
	 * Seconds until the real New Year, through its last minute and, below zero,
	 * the party after it. Left out the rest of the year.
	 */
	midnight?: number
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
/** Chance that a set changing channel lands on a rare one. */
const rareChance = 0.05
/** Chance that a takeover shows a rare one. */
const rareTakeoverChance = 0.25
/** Hits leave a set on a rare channel alone for this long. */
const rareHold = 9
/** Silence before the sets start switching off, and how long they all take. */
const offAfter = 4
const offOver = 5
/** How long the sets take to come back on, and to drift apart again. */
const wakeOver = 0.6
const driftOver = 1
/** Each hit changes one set in this many; the strongest change twice that. */
const setsPerFlip = 9
const noiseDecay = 5
/** Share of the sets that show the real countdown as its last minute starts. */
const finaleShare = 0.5
/** Seconds before midnight by which every set shows it. */
const finaleAll = 15
/** Every second jolts the sets for this many before midnight. */
const finaleJolts = 10
/** Every set shows the fireworks for this long, then some wander off. */
const partyAll = 25
/** Chance that a set changing channel mid-party goes back to the fireworks. */
const partyChance = 0.5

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
	/** Seconds left on the New Year channel; below zero it shows fireworks. */
	remaining = countdownFrom
	/** True for one update on each of the final seconds, and at midnight. */
	jolt = false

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
	/** The order sets join the real countdown in; undefined the rest of the year. */
	#finaleOrder: TvSet[] | undefined

	constructor(count: number) {
		const common = this.#pool(false)
		this.sets = Array.from({ length: count }, (_, i) => {
			const channel = common[i % common.length]
			return {
				channel,
				variant: i,
				nextVariant: i,
				hold: 0,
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

	update(delta: number, { active, hit, listening, midnight }: Beat) {
		this.#sinceFlip += delta
		this.jolt = false
		// Nobody falls asleep on New Year's Eve
		const awake = active || !listening || midnight !== undefined
		this.#silence = awake ? 0 : this.#silence + delta

		if (!this.#asleep && this.#silence > offAfter) this.#sleep()
		else if (this.#asleep && this.#silence === 0) this.#wake()

		if (midnight !== undefined) {
			this.#celebrate(midnight, hit)
		} else {
			if (this.#finaleOrder) this.#endFinale()
			if (!this.#asleep) this.#direct(delta, hit, listening)
		}
		this.#animate(delta)
	}

	#pool(rare: boolean) {
		return this.#available.filter((id) => rareChannels.has(id) === rare)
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

		this.#flip(
			hit,
			this.sets.filter(({ hold }) => hold <= 0),
			(set) => this.#freshChannel(set)
		)
	}

	/** Changes the channel on some of the given sets if this hit calls for it. */
	#flip(hit: number, sets: TvSet[], choose: (set: TvSet) => ChannelId) {
		const hitFlip = hit >= hitThreshold && this.#sinceFlip >= flipGap
		if (hitFlip || this.#sinceFlip >= maxFlipGap) {
			const share = Math.ceil(this.sets.length / setsPerFlip)
			const count = hit > 0.75 ? share * 2 : share
			for (const set of shuffled(sets).slice(0, count)) {
				this.#retune(set, choose(set))
			}
			this.#sinceFlip = 0
		}
	}

	/** The real New Year: the countdown spreads to every set, then a party. */
	#celebrate(midnight: number, hit: number) {
		// The clock was wound back, for testing: start the build-up over
		if (this.#finaleOrder && midnight > this.remaining + 1) this.#endFinale()

		if (!this.#finaleOrder) {
			this.#finaleOrder = shuffled(this.sets)
			this.#takeoverLeft = 0
			this.#wallNext = false
			this.#wallIn = 0
		}

		const before = this.remaining
		this.remaining = midnight
		if (
			midnight <= finaleJolts &&
			midnight > -1 &&
			Math.ceil(before) !== Math.ceil(midnight)
		) {
			this.jolt = true
			for (const set of this.sets) {
				set.noise = Math.max(set.noise, midnight > 0 ? 0.45 : 1)
			}
		}

		const elsewhere = (set: TvSet) => {
			const channel = this.#freshChannel(set)
			return channel === Channel.NewYear ? Channel.Eye : channel
		}

		if (midnight < -partyAll) {
			this.#flip(hit, this.sets, (set) =>
				set.channel !== Channel.NewYear && Math.random() < partyChance
					? Channel.NewYear
					: elsewhere(set)
			)
			return
		}

		// How far through the build-up, from the last minute to everyone in
		const built = Math.min(1, Math.max(0, (60 - midnight) / (60 - finaleAll)))
		const share = finaleShare + (1 - finaleShare) * built
		const joined = Math.ceil(this.sets.length * share)
		this.#finaleOrder.forEach((set, i) => {
			if (i < joined && set.nextChannel !== Channel.NewYear) {
				this.#retune(set, Channel.NewYear)
			}
		})

		const rest = this.#finaleOrder.slice(joined)
		if (rest.length > 0) this.#flip(hit, rest, elsewhere)
	}

	#endFinale() {
		this.#finaleOrder = undefined
		this.#takeoverIn = between(takeoverEvery)
		for (const set of this.sets) {
			if (set.nextChannel === Channel.NewYear) {
				this.#retune(set, this.#freshChannel(set))
			}
		}
	}

	#startTakeover() {
		const channel = pick(this.#pool(Math.random() < rareTakeoverChance))
		const isCountdown = channel === Channel.NewYear
		if (isCountdown) this.remaining = countdownFrom
		this.#wallNext = this.#wallTurn
		this.#wallTurn = !this.#wallTurn
		this.#wallIn = 0
		this.#takeoverLeft = isCountdown ? countdownLength : between(takeoverLasts)
		for (const set of this.sets) {
			this.#retune(set, channel)
			set.nextVariant = 0
		}
	}

	#endTakeover() {
		// Leave the wall all at once, then drift apart one by one
		this.#wallNext = false
		this.#wallIn = 0
		this.#takeoverIn = between(takeoverEvery)
		this.#sinceFlip = 0
		shuffled(this.sets).forEach((set, i) => {
			if (this.wall) set.noise = 1
			this.#retune(
				set,
				this.#freshChannel(set),
				(i / this.sets.length) * driftOver
			)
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
			wait += (between([0.4, 1.6]) * offOver) / this.sets.length
		}
	}

	#wake() {
		this.#asleep = false
		this.#takeoverIn = between(takeoverEvery)
		this.#sinceFlip = 0
		if (this.wall) this.#wallIn = 0
		shuffled(this.sets).forEach((set, i) => {
			const wait = (i / this.sets.length) * wakeOver
			set.powerIn = wait
			set.nextOn = true
			this.#retune(set, this.#freshChannel(set), wait)
		})
	}

	#retune(set: TvSet, channel: ChannelId, wait = 0) {
		set.nextChannel = channel
		set.nextVariant = this.sets.indexOf(set)
		set.retuneIn = wait
	}

	/**
	 * A channel other than the set's own, from those showing least: usually a
	 * common one, now and then a rare one.
	 */
	#freshChannel(set: TvSet): ChannelId {
		const others = this.#pool(Math.random() < rareChance).filter(
			(id) => id !== set.channel
		)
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

		// The pretend countdown runs only while it's showing, so it always opens
		// on the first number
		if (!this.#finaleOrder) {
			const showing = this.sets.some((set) => set.channel === Channel.NewYear)
			this.remaining -= delta
			if (!showing || this.remaining <= -countdownParty) {
				this.remaining = countdownFrom
			}
		}

		for (const set of this.sets) {
			set.noise *= Math.exp(-delta * noiseDecay)
			set.hold -= delta

			set.retuneIn -= delta
			if (set.retuneIn <= 0) {
				set.channel = set.nextChannel
				set.variant = set.nextVariant
				set.hold = !rareChannels.has(set.channel)
					? 0
					: set.channel === Channel.NewYear
						? this.remaining + countdownParty
						: rareHold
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
