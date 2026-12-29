import { setContext, getContext } from 'svelte'

const key = Symbol('analyser-context')

/** Number of log-spaced bins in `log01` and `logSmooth01`. */
export const LOG_BIN_COUNT = 128
/** Lowest frequency covered by the log bins. */
export const LOG_MIN_HZ = 20
/** Highest frequency covered by the log bins. */
export const LOG_MAX_HZ = 16_000

interface Context {
	/** The fast (1024-sample) analyser node, once the mic is connected. */
	current: AnalyserNode | undefined

	/** Raw FFT bins in decibels (negative values), from the fast analyser. */
	spectrumDb: Float32Array

	/**
	 * FFT bins scaled to [0..1] against the music's own loudness, lightly
	 * smoothed. 512 bins of ~47 Hz each.
	 */
	spectrum01: Float32Array

	/** Log-binned spectrum [0..1] from the high-resolution analyser. */
	log01: Float32Array

	/** Log-binned spectrum with extra temporal smoothing (best for bars/meshes). */
	logSmooth01: Float32Array

	/**
	 * Log spectrum level [0..1] at a frequency, interpolated between bins.
	 * Reads `logSmooth01` by default, `log01` when `smooth` is false.
	 */
	sampleHz: (hz: number, smooth?: boolean) => number

	/** Simple energy bands [0..1]. */
	bands: Bands

	/** Time-domain RMS (roughly 0..1). Absolute, not auto-levelled. */
	rms: number

	/** Peak absolute sample (0..1). */
	peak: number

	/** Smoothed “level” (0..1) using attack/release smoothing of `rms`. */
	level: number

	/** Very smoothed “mood” level. */
	slowLevel: number

	/** Transient energy: fast level minus slow level (0..1-ish). */
	punch: number

	/** Perceptual-ish loudness (band-weighted, normalized). */
	loudness: number

	/** Shaped loudness curve for visuals (gamma + floor). */
	energyCurve: number

	/** Spectral flux (onset-ish). Bigger = more “hits”. */
	flux: number

	/**
	 * True for exactly one update when a hit is detected (adaptive threshold,
	 * at most one per 100 ms, only while there's sound).
	 */
	onset: boolean
	onsetStrength: number

	/** Tilt of energy [-1..1] (low vs high). */
	tilt: number

	/** Spectral centroid in Hz (brightness). */
	centroidHz: number

	/** Drum hit envelopes (0..1): jump on a hit in that band, then decay. */
	kick: number
	snare: number
	hat: number

	/** True for exactly one update when a hit is detected in that band. */
	kickOnset: boolean
	snareOnset: boolean
	hatOnset: boolean

	/** True when there’s meaningful sound; useful to gate effects. */
	active: boolean
}

interface Bands {
	bass: number
	lowMid: number
	mid: number
	highMid: number
	treble: number
	air: number
}

// ---- Tuning knobs (feel free to tweak) ----

/** Fast analyser: short window for transients, onsets and `spectrum01`. */
const fastFftSize = 1024
/** Fine analyser: ~12 Hz bins so the low end of the log spectrum is real. */
const fineFftSize = 4096

// Auto level. Each bin is scaled between its own noise floor (so silence stays
// at 0 with any mic) and its own recent peak.
/** How far above a bin's noise floor its 0 sits, to hide noise fluctuations. */
const noiseMarginDb = 10
/**
 * The noise floor follows a time-smoothed level, not raw frames: noise in a
 * single FFT bin swings 10-20 dB frame to frame, and following every dip would
 * put the floor far below the real noise. Per 24 Hz update.
 */
const noiseSmoothing = 0.1
/** How quickly the noise floor drops to a quieter level (per 24 Hz update). */
const noiseFall = 0.3
/**
 * How quickly the noise floor creeps back up. Slow, so it tracks the room's
 * noise rather than the music's quiet moments.
 */
const noiseRiseDbPerSec = 1
/**
 * For this long after the mic connects the noise floor rises quickly: the
 * first frames come from a part-filled window and can seed it far too low.
 */
const noiseWarmupSeconds = 2
const noiseWarmupRiseDbPerSec = 30
/** Smallest range between a bin's 0 and its 1, so noise is never stretched to full height. */
const minSpanDb = 20
/** How quickly the ceiling rises to meet louder music (per 24 Hz update). */
const ceilingAttack = 0.5
/** How quickly the ceiling falls back when the music gets quieter. */
const ceilingReleaseDbPerSec = 3
/** How far below the typical level a quiet bin's own ceiling may sit. */
const maxBinBoostDb = 15
/**
 * Energy per FFT bin falls ~3 dB per octave even when every octave holds the
 * same energy (bins are a fixed width in Hz), so tilt bins up by this much per
 * octave around `tiltPivotHz` to make an even spectrum read flat.
 */
const tiltDbPerOctave = 3
const tiltPivotHz = 1000

// Spectrum smoothing (per 24 Hz update): rise quickly, fall more slowly.
const spectrumAttack = 0.6
const spectrumRelease = 0.2

// attack/release for level smoothing
const attack = 0.35
const release = 0.08

// activity gate
const activeThreshold = 0.06
const activeHoldSeconds = 0.4

// onsets
/** Shortest gap between two onsets in the same detector. */
const minOnsetGapSeconds = 0.1
/** How fast drum envelopes decay after a hit (per second). */
const hitDecay = 10

/** Frequency ranges whose flux drives each drum detector. */
const drumRanges = {
	kick: [[40, 130]],
	// snare body plus its crack/rattle
	snare: [
		[150, 300],
		[1500, 5000],
	],
	hat: [[7000, 16000]],
} satisfies Record<string, [number, number][]>

// ---- Helpers ----

const clamp01 = (x: number) => Math.max(0, Math.min(1, x))

/**
 * Converts a per-update easing factor `k`, tuned for the old 24 Hz update
 * rate, into the factor that gives the same result over `dt` seconds.
 */
const ease = (k: number, dt: number) => 1 - Math.pow(1 - k, dt * 24)

/** Silence comes back as -Infinity; keep the maths finite. */
const finiteDb = (db: number) => (db > -200 ? db : -200)

const shape = (x: number, floor = 0.02, gamma = 1.6) => {
	const y = Math.max(0, x - floor) / (1 - floor)
	return Math.pow(clamp01(y), 1 / gamma)
}

const logSpan = Math.log(LOG_MAX_HZ / LOG_MIN_HZ)

/** Fractional log-bin position of a frequency (bin i spans [i, i + 1)). */
const hzToLogPosition = (hz: number) =>
	(Math.log(hz / LOG_MIN_HZ) / logSpan) * LOG_BIN_COUNT

const logBinHz = (position: number) =>
	LOG_MIN_HZ * Math.exp((position / LOG_BIN_COUNT) * logSpan)

const average = (arr: Float32Array, a: number, b: number) => {
	if (b < a) return 0
	let sum = 0
	for (let i = a; i <= b; i++) sum += arr[i]
	return sum / (b - a + 1)
}

/** Inclusive FFT bin range for a frequency range. */
const hzRange = (
	binHz: number,
	bins: number,
	lowHz: number,
	highHz: number
) => {
	const clampIndex = (i: number) => Math.max(0, Math.min(bins - 1, i))
	const a = clampIndex(Math.round(lowHz / binHz))
	const b = clampIndex(Math.round(highHz / binHz))
	return { a, b: Math.max(a, b) }
}

/**
 * How to build each log bin from FFT bins: average FFT bins [start..end], or,
 * when the log bin is narrower than one FFT bin (end < 0), interpolate between
 * FFT bins at start + t so neighbouring log bins don't just repeat each other.
 */
interface LogMap {
	start: Int32Array
	end: Int32Array
	t: Float32Array
}

const createLogMap = (binHz: number, bins: number): LogMap => {
	const map: LogMap = {
		start: new Int32Array(LOG_BIN_COUNT),
		end: new Int32Array(LOG_BIN_COUNT),
		t: new Float32Array(LOG_BIN_COUNT),
	}

	for (let i = 0; i < LOG_BIN_COUNT; i++) {
		const a = logBinHz(i) / binHz
		const b = logBinHz(i + 1) / binHz

		if (b - a < 1) {
			const center = Math.min(bins - 1, (a + b) / 2)
			map.start[i] = Math.floor(center)
			map.t[i] = center - Math.floor(center)
			map.end[i] = -1
		} else {
			const { a: start, b: end } = hzRange(
				binHz,
				bins,
				logBinHz(i),
				logBinHz(i + 1)
			)
			map.start[i] = start
			map.end[i] = end
		}
	}

	return map
}

const readLogMap = (map: LogMap, src: Float32Array, out: Float32Array) => {
	const last = src.length - 1
	for (let i = 0; i < LOG_BIN_COUNT; i++) {
		const start = map.start[i]
		const end = map.end[i]
		if (end < 0) {
			const a = src[start]
			const b = src[Math.min(start + 1, last)]
			out[i] = a + (b - a) * map.t[i]
		} else {
			out[i] = average(src, start, end)
		}
	}
}

/**
 * Scales a spectrum in dB to [0..1] so routes use the full range at any
 * volume, with any mic, and across the whole frequency range.
 *
 * Bins are first tilted so an evenly spread spectrum reads flat. Each bin then
 * tracks its own noise floor (its recent minimum) and its own ceiling (its
 * recent peak) and is scaled between them. A bin's ceiling can't sit more than
 * `maxBinBoostDb` below the typical level across all octaves, so bins with
 * little going on aren't blown up to full height.
 */
class AutoLevel {
	/** Typical (octave-weighted average) bin ceiling, in tilted dB. */
	reference = -100
	binCeilings: Float32Array
	/** Time-smoothed level per bin, which the noise floor follows. */
	binSmooth: Float32Array
	binNoise: Float32Array
	/** Per-bin dB added to compensate for the spectrum's natural slope. */
	tilt: Float32Array
	/** Per-bin weights for the reference, equal per octave, summing to 1. */
	weights: Float32Array

	constructor(bins: number, binHz: number) {
		this.binCeilings = new Float32Array(bins).fill(-100)
		this.binSmooth = new Float32Array(bins).fill(-100)
		this.binNoise = new Float32Array(bins)
		this.tilt = new Float32Array(bins)
		this.weights = new Float32Array(bins)

		let total = 0
		for (let i = 0; i < bins; i++) {
			const hz = Math.max(1, i) * binHz
			this.tilt[i] = tiltDbPerOctave * Math.log2(hz / tiltPivotHz)
			// Weight 1/f gives every octave the same say; skip DC and sub-bass.
			const w = hz >= 30 ? 1 / hz : 0
			this.weights[i] = w
			total += w
		}
		if (total > 0) {
			for (let i = 0; i < bins; i++) this.weights[i] /= total
		}
	}

	/** Whether the per-bin trackers have been seeded from a first frame. */
	primed = false
	/** Seconds since the trackers were seeded. */
	age = 0

	apply(db: Float32Array, out: Float32Array, dt: number) {
		if (!this.primed) {
			// Seed from the first frame with real data so nothing has to climb
			// from an arbitrary start value. The first frames after connecting
			// can be empty (-Infinity).
			let hasData = false
			for (let i = 1; i < db.length; i++) {
				if (db[i] > -190) {
					hasData = true
					break
				}
			}
			if (!hasData) {
				out.fill(0)
				return
			}
			for (let i = 0; i < db.length; i++) {
				const v = finiteDb(db[i]) + this.tilt[i]
				this.binSmooth[i] = v
				this.binNoise[i] = v
				this.binCeilings[i] = v
			}
			this.primed = true
		}

		const rise = ease(ceilingAttack, dt)
		const fall = ceilingReleaseDbPerSec * dt
		const smoothK = ease(noiseSmoothing, dt)
		const noiseDown = ease(noiseFall, dt)
		this.age += dt
		const noiseUp =
			(this.age < noiseWarmupSeconds
				? noiseWarmupRiseDbPerSec
				: noiseRiseDbPerSec) * dt

		let reference = 0
		for (let i = 0; i < db.length; i++) {
			const v = finiteDb(db[i]) + this.tilt[i]

			// Peak: rise quickly, fall back slowly.
			const ceiling = this.binCeilings[i]
			this.binCeilings[i] =
				v > ceiling
					? ceiling + (v - ceiling) * rise
					: Math.max(v, ceiling - fall)

			// Noise floor: follow the smoothed level down quickly, creep back up
			// slowly.
			const smooth = (this.binSmooth[i] += (v - this.binSmooth[i]) * smoothK)
			const noise = this.binNoise[i]
			this.binNoise[i] =
				smooth < noise
					? noise + (smooth - noise) * noiseDown
					: Math.min(smooth, noise + noiseUp)

			reference +=
				this.weights[i] * Math.max(this.binCeilings[i], this.binNoise[i])
		}
		this.reference = reference

		for (let i = 0; i < db.length; i++) {
			const v = finiteDb(db[i]) + this.tilt[i]
			const bottom = this.binNoise[i] + noiseMarginDb
			const top = Math.max(
				this.binCeilings[i],
				reference - maxBinBoostDb,
				bottom + minSpanDb
			)
			out[i] = clamp01((v - bottom) / (top - bottom))
		}
	}
}

/**
 * Adaptive onset detection: fires when a value jumps well above its own
 * recent average, at most once per `minOnsetGapSeconds`.
 */
class OnsetDetector {
	avg = 0
	dev = 0
	sinceLast = Infinity
	onset = false
	strength = 0

	update(value: number, dt: number, gate: boolean) {
		// Compare against history before this update joins it.
		const threshold = this.avg + 2 * this.dev
		const over = value - threshold

		this.sinceLast += dt
		this.onset = gate && over > 0 && this.sinceLast >= minOnsetGapSeconds
		this.strength = this.onset ? clamp01(over / (0.0001 + 3 * this.dev)) : 0
		if (this.onset) this.sinceLast = 0

		const k = ease(0.05, dt)
		this.avg += (value - this.avg) * k
		this.dev += (Math.abs(value - this.avg) - this.dev) * k
	}
}

/** Log-bin index ranges for each drum detector's frequency ranges. */
const drumLogRanges = Object.fromEntries(
	Object.entries(drumRanges).map(([name, ranges]) => [
		name,
		ranges.map(([low, high]) => ({
			a: Math.max(0, Math.floor(hzToLogPosition(low))),
			b: Math.min(LOG_BIN_COUNT - 1, Math.floor(hzToLogPosition(high))),
		})),
	])
) as Record<keyof typeof drumRanges, { a: number; b: number }[]>

export const provideAnalyser = () => {
	let analyser = $state.raw<AnalyserNode>()
	let fine: AnalyserNode | undefined

	// ---- Backing storage (no per-frame allocs) ----
	let timeData = new Float32Array()
	let spectrumDb = new Float32Array()
	let fastRaw01 = new Float32Array()
	let spectrum01 = new Float32Array()
	let fineDb = new Float32Array()
	let fineRaw01 = new Float32Array()
	let fine01 = new Float32Array()
	const log01 = new Float32Array(LOG_BIN_COUNT)
	const logSmooth01 = new Float32Array(LOG_BIN_COUNT)
	/** Unsmoothed log spectrum from the fast analyser, for flux. */
	const fastLog01 = new Float32Array(LOG_BIN_COUNT)
	const prevFastLog01 = new Float32Array(LOG_BIN_COUNT)

	let fastLevel = new AutoLevel(0, 1)
	let fineLevel = new AutoLevel(0, 1)
	let fastLogMap = createLogMap(1, 1)
	let fineLogMap = createLogMap(1, 1)
	let fineBinHz = 0

	// cached scalars
	let rms = 0
	let peak = 0

	let level = 0
	let slowLevel = 0
	let punch = 0

	let loudness = 0
	let energyCurve = 0

	let flux = 0
	let centroidHz = 0
	let tilt = 0

	const onsetDetector = new OnsetDetector()
	const drumDetectors = {
		kick: new OnsetDetector(),
		snare: new OnsetDetector(),
		hat: new OnsetDetector(),
	}
	const drums = { kick: 0, snare: 0, hat: 0 }

	let active = false
	let activeHold = 0

	const bands: Bands = {
		bass: 0,
		lowMid: 0,
		mid: 0,
		highMid: 0,
		treble: 0,
		air: 0,
	}

	// band ranges on the fine analyser (tweak to taste)
	const bandHz: Record<keyof Bands, [number, number]> = {
		bass: [20, 150],
		lowMid: [150, 400],
		mid: [400, 1200],
		highMid: [1200, 3000],
		treble: [3000, 8000],
		air: [8000, 16000],
	}
	let bandRanges = {} as Record<keyof Bands, { a: number; b: number }>

	const setup = (
		sampleRate: number,
		fast: AnalyserNode,
		fineNode: AnalyserNode
	) => {
		const fastBins = fast.frequencyBinCount
		const fineBins = fineNode.frequencyBinCount
		fineBinHz = sampleRate / fineNode.fftSize

		timeData = new Float32Array(fast.fftSize)
		spectrumDb = new Float32Array(fastBins)
		fastRaw01 = new Float32Array(fastBins)
		spectrum01 = new Float32Array(fastBins)
		fineDb = new Float32Array(fineBins)
		fineRaw01 = new Float32Array(fineBins)
		fine01 = new Float32Array(fineBins)

		fastLevel = new AutoLevel(fastBins, sampleRate / fast.fftSize)
		fineLevel = new AutoLevel(fineBins, fineBinHz)
		fastLogMap = createLogMap(sampleRate / fast.fftSize, fastBins)
		fineLogMap = createLogMap(fineBinHz, fineBins)

		bandRanges = Object.fromEntries(
			Object.entries(bandHz).map(([name, [low, high]]) => [
				name,
				hzRange(fineBinHz, fineBins, low, high),
			])
		) as typeof bandRanges
	}

	const smoothInto = (
		target: Float32Array,
		out: Float32Array,
		up: number,
		down: number
	) => {
		for (let i = 0; i < out.length; i++) {
			const t = target[i]
			out[i] += (t - out[i]) * (t > out[i] ? up : down)
		}
	}

	const update = (dt: number) => {
		if (!analyser || !fine) return

		const up = ease(spectrumAttack, dt)
		const down = ease(spectrumRelease, dt)

		// --- Fast spectrum: auto-levelled, then lightly smoothed ---
		analyser.getFloatFrequencyData(spectrumDb)
		fastLevel.apply(spectrumDb, fastRaw01, dt)
		smoothInto(fastRaw01, spectrum01, up, down)

		// --- Fine spectrum → log bins (musical-looking) ---
		fine.getFloatFrequencyData(fineDb)
		fineLevel.apply(fineDb, fineRaw01, dt)
		smoothInto(fineRaw01, fine01, up, down)
		readLogMap(fineLogMap, fine01, log01)

		const logK = ease(0.25, dt)
		for (let i = 0; i < LOG_BIN_COUNT; i++) {
			logSmooth01[i] += (log01[i] - logSmooth01[i]) * logK
		}

		// --- Bands ---
		for (const name in bandRanges) {
			const { a, b } = bandRanges[name as keyof Bands]
			bands[name as keyof Bands] = average(fine01, a, b)
		}

		// --- Time-domain RMS + peak ---
		analyser.getFloatTimeDomainData(timeData)
		let sumSq = 0
		let p = 0
		for (let i = 0, l = timeData.length; i < l; i++) {
			const x = timeData[i]
			const ax = Math.abs(x)
			if (ax > p) p = ax
			sumSq += x * x
		}
		rms = Math.sqrt(sumSq / timeData.length)
		peak = Math.min(1, p)

		// Smoothed level (attack/release)
		level += (rms - level) * ease(rms > level ? attack : release, dt)

		// --- Slow level + punch (transients without beat detection) ---
		slowLevel += (level - slowLevel) * ease(0.03, dt)
		punch = Math.max(0, level - slowLevel)

		// --- Perceptual-ish loudness (band weighted, normalized) ---
		{
			// total weight = 0.4 + 0.8 + 1.0 + 0.9 + 0.7 + 0.4 = 4.2
			const totalWeight = 4.2
			const lRaw =
				bands.bass * 0.4 +
				bands.lowMid * 0.8 +
				bands.mid * 1.0 +
				bands.highMid * 0.9 +
				bands.treble * 0.7 +
				bands.air * 0.4

			loudness += (lRaw / totalWeight - loudness) * ease(0.2, dt)
			loudness = clamp01(loudness)
		}

		// --- Shaped curve for visuals ---
		energyCurve = shape(loudness)

		// --- Activity gate ---
		activeHold =
			energyCurve > activeThreshold
				? activeHoldSeconds
				: Math.max(0, activeHold - dt)
		active = activeHold > 0

		// --- Spectral flux over log bins of the unsmoothed fast spectrum ---
		// Log bins weight frequencies the way we hear them, so kicks count as
		// much as cymbals.
		readLogMap(fastLogMap, fastRaw01, fastLog01)
		let total = 0
		for (let i = 0; i < LOG_BIN_COUNT; i++) {
			const d = fastLog01[i] - prevFastLog01[i]
			if (d > 0) total += d
		}
		flux = total / LOG_BIN_COUNT

		onsetDetector.update(flux, dt, active)

		// --- Drum hits: onsets in each drum's frequency ranges ---
		const decay = Math.exp(-dt * hitDecay)
		for (const name in drumDetectors) {
			const drum = name as keyof typeof drumDetectors
			let sum = 0
			let n = 0
			for (const { a, b } of drumLogRanges[drum]) {
				for (let i = a; i <= b; i++) {
					const d = fastLog01[i] - prevFastLog01[i]
					if (d > 0) sum += d
					n++
				}
			}
			const detector = drumDetectors[drum]
			detector.update(n ? sum / n : 0, dt, active)

			drums[drum] *= decay
			if (detector.onset) {
				drums[drum] = Math.max(drums[drum], 0.6 + 0.4 * detector.strength)
			}
		}

		prevFastLog01.set(fastLog01)

		// --- Spectral centroid (brightness) ---
		let num = 0
		let den = 0
		for (let i = 0; i < fine01.length; i++) {
			const w = fine01[i]
			num += i * fineBinHz * w
			den += w
		}
		centroidHz = den > 0 ? num / den : 0

		// --- Tilt [-1..1] (low vs high) ---
		{
			const low = (bands.bass + bands.lowMid + bands.mid) / 3
			const high = (bands.highMid + bands.treble + bands.air) / 3
			// map roughly into [-1..1]
			tilt = clamp01((high - low) * 0.75 + 0.5) * 2 - 1
		}
	}

	const sampleHz = (hz: number, smooth = true) => {
		const src = smooth ? logSmooth01 : log01
		// Bin i covers [i, i + 1), so its value sits at i + 0.5.
		const p = Math.max(
			0,
			Math.min(LOG_BIN_COUNT - 1, hzToLogPosition(hz) - 0.5)
		)
		const i = Math.floor(p)
		const a = src[i]
		const b = src[Math.min(i + 1, LOG_BIN_COUNT - 1)]
		return a + (b - a) * (p - i)
	}

	$effect(() => {
		let cancelled = false
		let stream: MediaStream | undefined
		let audioContext: AudioContext | undefined

		// Browsers can start an AudioContext suspended until the user interacts.
		const resume = () => {
			if (audioContext?.state === 'suspended') {
				audioContext.resume().catch(() => {
					// try again on the next interaction
				})
			}
		}

		const start = async () => {
			try {
				const media = await navigator.mediaDevices.getUserMedia({
					audio: {
						echoCancellation: false,
						noiseSuppression: false,
						autoGainControl: false,
					},
				})

				// Torn down while waiting for permission: release the mic again.
				if (cancelled) {
					media.getTracks().forEach((t) => t.stop())
					return
				}

				stream = media
				audioContext = new AudioContext()
				resume()

				const source = audioContext.createMediaStreamSource(media)

				// Smoothing is done here instead, frame-rate independently, so
				// flux sees the raw spectrum.
				const fastNode = audioContext.createAnalyser()
				fastNode.fftSize = fastFftSize
				fastNode.smoothingTimeConstant = 0

				const fineNode = audioContext.createAnalyser()
				fineNode.fftSize = fineFftSize
				fineNode.smoothingTimeConstant = 0

				source.connect(fastNode)
				source.connect(fineNode)

				setup(audioContext.sampleRate, fastNode, fineNode)
				fine = fineNode
				analyser = fastNode
			} catch (error) {
				console.error('Error accessing microphone:', error)
			}
		}

		window.addEventListener('pointerdown', resume)
		window.addEventListener('keydown', resume)
		void start()

		return () => {
			cancelled = true
			window.removeEventListener('pointerdown', resume)
			window.removeEventListener('keydown', resume)
			stream?.getTracks().forEach((t) => t.stop())
			audioContext?.close().catch(() => {
				// context may already be closed
			})
			stream = undefined
			audioContext = undefined
			fine = undefined
			analyser = undefined
		}
	})

	// Update once per animation frame, in step with rendering.
	$effect(() => {
		if (!analyser) return

		let id = 0
		let last = performance.now()

		const loop = (now: number) => {
			// Cap dt so a stalled tab doesn't jump every smoother at once.
			const dt = Math.min(0.1, Math.max(0, (now - last) / 1000))
			last = now
			update(dt)
			id = requestAnimationFrame(loop)
		}

		id = requestAnimationFrame(loop)
		return () => cancelAnimationFrame(id)
	})

	const context: Context = {
		get current() {
			return analyser
		},
		get spectrumDb() {
			return spectrumDb
		},
		get spectrum01() {
			return spectrum01
		},
		get log01() {
			return log01
		},
		get logSmooth01() {
			return logSmooth01
		},
		sampleHz,
		get bands() {
			return bands
		},
		get rms() {
			return rms
		},
		get peak() {
			return peak
		},
		get level() {
			return level
		},
		get slowLevel() {
			return slowLevel
		},
		get punch() {
			return punch
		},
		get loudness() {
			return loudness
		},
		get energyCurve() {
			return energyCurve
		},
		get flux() {
			return flux
		},
		get onset() {
			return onsetDetector.onset
		},
		get onsetStrength() {
			return onsetDetector.strength
		},
		get centroidHz() {
			return centroidHz
		},
		get tilt() {
			return tilt
		},
		get kick() {
			return drums.kick
		},
		get snare() {
			return drums.snare
		},
		get hat() {
			return drums.hat
		},
		get kickOnset() {
			return drumDetectors.kick.onset
		},
		get snareOnset() {
			return drumDetectors.snare.onset
		},
		get hatOnset() {
			return drumDetectors.hat.onset
		},
		get active() {
			return active
		},
	}

	setContext<Context>(key, context)
}

export const useAnalyser = (): Context => {
	return getContext<Context>(key)
}
