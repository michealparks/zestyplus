import type { ColorRepresentation, VideoTexture } from 'three/webgpu'

/** Four colours, from the darkest to the brightest. */
export type Palette = [
	ColorRepresentation,
	ColorRepresentation,
	ColorRepresentation,
	ColorRepresentation,
]
import {
	ClampToEdgeWrapping,
	Color,
	DataTexture,
	HalfFloatType,
	LinearFilter,
	MeshBasicNodeMaterial,
	MeshStandardNodeMaterial,
	NearestFilter,
	NoBlending,
	QuadMesh,
	RedFormat,
	RenderTarget,
	UnsignedByteType,
	Vector2,
} from 'three/webgpu'
import {
	Fn,
	If,
	cos,
	dot,
	exp,
	float,
	floor,
	length,
	materialColor,
	max,
	min,
	mix,
	sin,
	smoothstep,
	step,
	texture,
	uniform,
	uv,
	vec2,
	vec3,
	vec4,
} from 'three/tsl'
import type Node from 'three/src/nodes/core/Node.js'
import { useTask, useThrelte } from '@threlte/core/webgpu'
import {
	LOG_BIN_COUNT,
	LOG_MAX_HZ,
	LOG_MIN_HZ,
	useAnalyser,
} from '../analyser.svelte'
import {
	createSmokeLayer,
	createModeSwitcher,
	createWarpModes,
	reachWindow,
	type Levels,
} from './blobModes'

interface MotionShaderOptions {
	/** Size of one pixelation block, in pixels. */
	pixelSize?: number
	/** How much a block's colour must change (0..√3) to count as motion. */
	threshold?: number
	/** 0..1, how much of the previous frame's motion lingers each frame. */
	persistence?: number
	/**
	 * Roughly how many seconds a block takes to ease to a new colour. Changes
	 * are instant at 0.
	 */
	smoothing?: number
	/** 0..1, how strongly the webcam shows over the material's own colour. */
	strength?: number
	/**
	 * How much of the surface the video covers, as a fraction of its width and
	 * height. The video is centred and fades out towards its edges. Covers the
	 * whole surface, without fading, when left out.
	 */
	coverage?: [width: number, height: number]
	/**
	 * `pixels` shows the moving blocks as hard squares in the webcam's colours.
	 * `blobs` melts them into soft, slowly drifting shapes coloured from
	 * `palette`.
	 */
	style?: 'pixels' | 'blobs'
	/**
	 * Blobs only: a gradient from the webcam's darkest to its brightest areas.
	 * Warm areas shift a little towards the bright end, cool ones towards the
	 * dark end.
	 */
	palette?: Palette
	/**
	 * Blobs only: palettes to cycle through instead of `palette`. A new one
	 * starts every `paletteSeconds`, blending in over that whole time, so the
	 * colours are always slowly on the move.
	 */
	palettes?: Palette[]
	/** Seconds each palette takes to blend into the next. */
	paletteSeconds?: number
	/**
	 * Blobs only: every 10 seconds, on a kick, crossfades at random between
	 * six ways the music works on the movement:
	 *
	 * - blobs: kicks swell and merge the blobs, each blob pulses with its own
	 *   frequency band.
	 * - smoke: the movement rises in tongues that a slow, swirling current
	 *   carries upwards, cooling down the palette like flame; energy speeds the
	 *   current, hats add finer swirls.
	 * - dots: a halftone grid where each dot's size follows its own frequency
	 *   band and kicks, and hats jiggle the dots.
	 * - kaleidoscope: the blobs mirrored into 5–8 wedges that spin with the
	 *   energy.
	 * - ripples: each kick drops a ripple whose rings spread and bend the
	 *   blobs like water; energy makes the waves stronger.
	 * - contours: the blob field drawn as topographic lines that ripple
	 *   outwards with the energy and kicks.
	 */
	modes?: boolean
	/**
	 * Lets the music shape the motion: the webcam still decides where things
	 * happen, the audio only how much. Louder music makes the camera more
	 * sensitive and the trails longer, movement on a kick registers harder,
	 * and in `blobs` style kicks swell the blobs, each blob responds to its own
	 * frequency band, energy speeds up the drift, hats ripple the edges, and
	 * tilt and snares shift the colours.
	 */
	audio?: boolean
	/**
	 * Blobs only: colours the blobs from a blurred copy of the whole image,
	 * snapped to this many flat tones, so the big shapes (a face, a shirt, the
	 * background) read as flat areas of palette colour without any detail.
	 * At 0 each blob takes one smooth colour from its own movement.
	 */
	shapes?: number
}

/** Dusk: indigo, slate blue, dusty rose, sand. */
const defaultPalette: Palette = ['#1e2442', '#3f5e78', '#b9776c', '#e6c29c']

/**
 * Blobs: how many blocks either side of a pixel feed into it. Each pixel
 * samples (2 × reach + 1)² blocks.
 */
const blobReach = 3
/** Blobs: width of each block's bump, in blocks. */
const blobSpread = 1.15
/** Blobs: field level at which a blob is fully opaque. */
const blobCutoff = 1.4
/**
 * Blobs with `shapes`: how much of the gap between two tones the step between
 * them takes up. Near 0 the tones cut hard; at 1 they blend smoothly.
 */
const shapeSoftness = 0.6
/** Blobs: how far the lookup point drifts, in blocks. */
const blobDrift = 0.35
/**
 * Blobs: field level where a blob starts to show. Higher gives crisper
 * outlines that follow the movement more closely.
 */
const blobEdge = 0.25

// ---- Audio tuning ----

/** How much louder music lowers the motion threshold (fraction of it). */
const audioThresholdDrop = 0.4
/** How much of the gap between persistence and 1 louder music closes. */
const audioPersistenceGain = 0.6
/** How much a kick boosts the motion it lands on (history can exceed 1). */
const kickMotionBoost = 0.4
/**
 * How much a kick widens each block's bump, in blocks. Kept small: past
 * about 1.4 the bumps are visibly cut off at `blobReach`.
 */
const kickSpread = 0.09
/** How much a kick lowers the opaque level, so blobs puff up and merge. */
const kickCutoffDrop = 0.16
/** How much a blob's own frequency band thickens its field. */
const bandSwell = 0.3
/** How much a blob's own frequency band brightens it. */
const bandGlow = 0.16
/**
 * Frequencies the palette maps onto: the darkest, coolest areas follow the
 * low end, the brightest, warmest ones the high end.
 */
const bandLowHz = 60
const bandHighHz = 6000
/** Hat ripple: size of the shimmer on the blobs' edges, in blocks. */
const hatRipple = 0.18

// ---- Other blob modes ----

/** Dots: radius in blocks at rest, per unit of band level, and on a kick. */
const dotRest = 0.22
const dotBand = 0.4
const dotKick = 0.16
/** Dots: the most motion history that still grows a dot. */
const dotMaxHistory = 1.3
/** Dots: width of a dot's soft edge, in blocks. */
const dotSoftness = 0.08
/** Dots: how far hats jiggle the dots, in blocks. */
const dotJiggle = 0.14
/**
 * Dots: how far each dot sits off its block's centre, at most, in blocks.
 * The biggest dot plus scatter plus jiggle must stay under 1.5 blocks, the
 * reach of the 3 × 3 neighbourhood the dots are drawn from.
 */
const dotScatter = 0.3
/**
 * Contours: width of each block's bump, in blocks. Wider than the blobs' for
 * a smoother field; kept below about 1.4, where `blobReach` cuts the bumps off.
 */
const contourSpread = 1.4
/** Smoke: strength where smoke starts to show, and where it's solid. */
const smokeEdge = 0.05
const smokeSolid = 0.7

/** A stable pseudo-random value in 0..1 for a point. */
const hash = (p: Node<'vec2'>) =>
	sin(dot(p, vec2(12.9898, 78.233)))
		.mul(43758.5453)
		.fract()

/** Position of a frequency across the log spectrum texture, 0..1. */
const logU = (hz: number) =>
	Math.log(hz / LOG_MIN_HZ) / Math.log(LOG_MAX_HZ / LOG_MIN_HZ)

/** Eases `value` towards `target`, rising and falling at different rates (per second). */
const follow = (
	value: number,
	target: number,
	dt: number,
	up: number,
	down: number
) =>
	value + (target - value) * (1 - Math.exp(-dt * (target > value ? up : down)))

/**
 * Pixelates the webcam and shows it only where there is motion: every frame an
 * offscreen pass compares the pixelated video with the previous frame and
 * writes `vec4(colour, motionHistory)` into one of two ping-ponged render
 * targets. The returned material blends the latest frame over its own colour
 * by that history, so still areas show the material and moving areas show the
 * webcam, fading out over a few frames.
 */
export const createWebcamMotionMaterial = (
	videoTexture: VideoTexture,
	{
		pixelSize = 20,
		threshold = 0.1,
		persistence = 0.9,
		smoothing = 0,
		strength = 1,
		coverage,
		style = 'pixels',
		palette = defaultPalette,
		palettes,
		paletteSeconds = 10,
		audio = false,
		shapes = 0,
		modes = false,
	}: MotionShaderOptions = {}
) => {
	const { renderer } = useThrelte()
	const analyser = audio ? useAnalyser() : undefined
	const width = 640
	const height = 480

	// Half floats so the fading history can decay below 1/255 instead of
	// getting stuck at the smallest 8-bit value.
	const targetOptions = {
		type: HalfFloatType,
		minFilter: NearestFilter,
		magFilter: NearestFilter,
		depthBuffer: false,
	}
	let readTarget = new RenderTarget(width, height, targetOptions)
	let writeTarget = new RenderTarget(width, height, targetOptions)

	const uResolution = uniform(new Vector2(width, height))
	const uPixelSize = uniform(pixelSize)
	const uThreshold = uniform(threshold)
	const uPersistence = uniform(persistence)
	/** How far blocks move towards their new colour this frame. */
	const uBlend = uniform(1)
	const uStrength = uniform(strength)

	// Driven by the music when `audio` is on; otherwise they keep these values.
	/** Extra weight for motion that lands on a kick. */
	const uBeatBoost = uniform(0)
	const uSpread = uniform(blobSpread)
	const uCutoff = uniform(blobCutoff)
	/** Drift phase, accumulated so a change in speed never makes it jump. */
	const uPhase = uniform(0)
	const uDrift = uniform(blobDrift)
	const uRipplePhase = uniform(0)
	const uHat = uniform(0)
	const uKick = uniform(0)
	/** Offset added to the palette index. */
	const uIndexShift = uniform(0)

	/** The smoothed log spectrum, so each blob can read its own band. */
	const spectrumData = new Uint8Array(LOG_BIN_COUNT)
	const spectrumTexture = new DataTexture(
		spectrumData,
		LOG_BIN_COUNT,
		1,
		RedFormat,
		UnsignedByteType
	)
	spectrumTexture.minFilter = LinearFilter
	spectrumTexture.magFilter = LinearFilter
	spectrumTexture.wrapS = ClampToEdgeWrapping
	spectrumTexture.needsUpdate = true
	const uSpectrum = texture(spectrumTexture)
	const bandLowU = logU(bandLowHz)
	const bandHighU = logU(bandHighHz)

	const uVideo = texture(videoTexture)
	const uPrevFrame = texture(readTarget.texture)
	const uLatestFrame = texture(writeTarget.texture)

	// Snap a UV to the centre of its pixelation block.
	const pixelate = (coord: Node<'vec2'>) => {
		const block = uPixelSize.div(uResolution)
		return floor(coord.div(block)).add(0.5).mul(block)
	}

	// Offscreen pass: pixelate + motion detection + history.
	const motionMaterial = new MeshBasicNodeMaterial()
	motionMaterial.blending = NoBlending
	motionMaterial.fragmentNode = Fn(() => {
		const blockUv = pixelate(uv())

		const curr = uVideo.sample(blockUv)
		const prev = uPrevFrame.sample(blockUv)

		// 1 where the block changed enough since last frame, else 0
		const motion = step(uThreshold, length(curr.rgb.sub(prev.rgb)))

		// prev alpha holds the motion history; let it fade out. Motion on a
		// kick counts for more, so moving in time leaves bigger blobs.
		const history = max(motion.mul(uBeatBoost.add(1)), prev.a.mul(uPersistence))

		// Appear faster than fading out, so brief movements still register
		const rising = step(prev.a, history)
		const historyBlend = mix(uBlend, uBlend.mul(3).min(1), rising)

		return vec4(
			mix(prev.rgb, curr.rgb, uBlend),
			mix(prev.a, history, historyBlend)
		)
	})()

	const quad = new QuadMesh(motionMaterial)

	let energy = 0
	let slowEnergy = 0
	let kick = 0
	let snare = 0
	let hat = 0
	/**
	 * A slower kick for the blobs' swell: it eases in over a few frames and
	 * breathes out over about half a second, instead of snapping.
	 */
	let blobKick = 0
	let lastRawKick = 0
	/** Shared with the other blob modes. */
	const levels: Levels = { energy: 0, kick: 0, hat: 0, kickHit: false }

	const updateAudio = (delta: number) => {
		if (!analyser) {
			uPhase.value += delta * 0.25
			return
		}

		// The kick envelope jumps on a hit and decays between them.
		levels.kickHit = analyser.kick > lastRawKick + 0.2
		lastRawKick = analyser.kick

		energy = follow(energy, analyser.energyCurve, delta, 6, 1.5)
		slowEnergy = follow(slowEnergy, analyser.energyCurve, delta, 0.5, 0.5)
		// The drum envelopes jump on a hit; ease into the jump and out of the
		// decay, so hits read as pulses rather than flashes.
		kick = follow(kick, analyser.kick, delta, 15, 8)
		snare = follow(snare, analyser.snare, delta, 15, 8)
		hat = follow(hat, analyser.hat, delta, 20, 10)
		blobKick = follow(blobKick, analyser.kick, delta, 8, 3)

		// Louder music: smaller movements register and linger longer.
		uThreshold.value = threshold * (1 - audioThresholdDrop * energy)
		uPersistence.value =
			persistence + (1 - persistence) * audioPersistenceGain * energy

		uBeatBoost.value = kickMotionBoost * kick
		uSpread.value = blobSpread + kickSpread * blobKick
		uCutoff.value = blobCutoff - kickCutoffDrop * blobKick

		uPhase.value += delta * (0.25 + 1.2 * energy)
		uDrift.value = blobDrift * (0.7 + 0.8 * slowEnergy)
		uRipplePhase.value += delta * 14
		uHat.value = hat
		uKick.value = kick
		levels.energy = energy
		levels.kick = kick
		levels.hat = hat
		uIndexShift.value = analyser.tilt * 0.12 + snare * 0.15

		const spectrum = analyser.logSmooth01
		for (let i = 0; i < LOG_BIN_COUNT; i += 1) {
			spectrumData[i] = Math.min(255, spectrum[i] * 255)
		}
		spectrumTexture.needsUpdate = true
	}

	useTask((delta) => {
		updateAudio(delta)
		uBlend.value = smoothing > 0 ? 1 - Math.exp(-delta / smoothing) : 1
		uPrevFrame.value = readTarget.texture

		const currentTarget = renderer.getRenderTarget()
		renderer.setRenderTarget(writeTarget)
		quad.render(renderer)
		renderer.setRenderTarget(currentTarget)

		uLatestFrame.value = writeTarget.texture
		;[readTarget, writeTarget] = [writeTarget, readTarget]
	})

	/**
	 * A smooth field over the blocks: every block within `blobReach` adds a
	 * Gaussian bump centred on it, scaled by its motion, so neighbouring moving
	 * blocks merge into blobs. The lookup point wanders over time so the blobs
	 * sway even when the motion holds still, and hats add a fine ripple.
	 */
	const sampleBlobs = (
		coord: Node<'vec2'>,
		/** Width of each block's bump, in blocks. */
		spread: Node<'float'> = uSpread
	) => {
		const blocks = uResolution.div(uPixelSize)
		const t = uPhase
		const base = coord.mul(blocks)
		const point = base
			.add(
				vec2(
					sin(base.y.mul(0.3).add(t)),
					cos(base.x.mul(0.25).add(t.mul(1.3)))
				).mul(uDrift)
			)
			.add(
				vec2(
					sin(base.y.mul(2.1).add(uRipplePhase)),
					cos(base.x.mul(1.9).add(uRipplePhase.mul(1.1)))
				).mul(uHat.mul(hatRipple))
			)
		const cell = floor(point)

		let field: Node<'float'> = float(0)
		let colour: Node<'vec3'> = vec3(0)
		// The same blocks, ignoring motion: a blurred copy of the image.
		let blurred: Node<'vec3'> = vec3(0)
		let blurWeight: Node<'float'> = float(0)
		for (let y = -blobReach; y <= blobReach; y += 1) {
			for (let x = -blobReach; x <= blobReach; x += 1) {
				const centre = cell.add(vec2(x + 0.5, y + 0.5))
				const block = uLatestFrame.sample(centre.div(blocks))
				const offset = point.sub(centre)
				const falloff = exp(
					dot(offset, offset).div(spread.mul(spread).mul(-2))
				).mul(reachWindow(offset, blobReach))
				const weight = falloff.mul(block.a)
				field = field.add(weight)
				colour = colour.add(block.rgb.mul(weight))
				if (shapes > 0) {
					blurred = blurred.add(block.rgb.mul(falloff))
					blurWeight = blurWeight.add(falloff)
				}
			}
		}

		const index =
			shapes > 0
				? snap(toIndex(blurred.div(max(blurWeight, 1e-4))))
				: toIndex(colour.div(max(field, 1e-4)))

		// Each blob follows its own band of the spectrum, read once per pixel
		// after the loop.
		const { rgb, band } = tone(index)
		const swollen = field.mul(band.mul(bandSwell).add(1))

		return {
			rgb,
			alpha: smoothstep(blobEdge, uCutoff, swollen),
			/** The raw field, for redrawing it in other ways. */
			field: swollen,
			/** The field before its frequency band swells it. */
			rawField: field,
			index,
		}
	}

	/**
	 * A halftone grid over the blocks: each moving block draws a dot whose
	 * size follows its motion, its own frequency band and the kick. Hats
	 * jiggle the dots. Checks the 3 × 3 nearest blocks so big dots can spill
	 * into their neighbours.
	 */
	const sampleDots = (coord: Node<'vec2'>) => {
		const blocks = uResolution.div(uPixelSize)
		const base = coord.mul(blocks)
		const cell = floor(base)

		let coverage: Node<'float'> = float(0)
		let colour: Node<'vec3'> = vec3(0)
		for (let y = -1; y <= 1; y += 1) {
			for (let x = -1; x <= 1; x += 1) {
				const blockCentre = cell.add(vec2(x + 0.5, y + 0.5))
				const block = uLatestFrame.sample(blockCentre.div(blocks))
				const { rgb, band } = tone(snap(toIndex(block.rgb)))
				// Scatter each dot off its block's centre, the same way every
				// frame, so the dots don't line up in a grid.
				const centre = blockCentre.add(
					vec2(hash(blockCentre), hash(blockCentre.add(vec2(17.3, 41.9))))
						.sub(0.5)
						.mul(dotScatter * 2)
				)
				const jiggle = vec2(
					sin(centre.y.mul(2.1).add(uRipplePhase)),
					cos(centre.x.mul(1.9).add(uRipplePhase.mul(1.1)))
				).mul(uHat.mul(dotJiggle))
				const radius = min(block.a, dotMaxHistory).mul(
					band.mul(dotBand).add(dotRest).add(uKick.mul(dotKick))
				)
				const distance = length(base.sub(centre.add(jiggle)))
				const cover = smoothstep(
					radius.sub(dotSoftness),
					radius,
					distance
				).oneMinus()
				// The most solid dot wins, so overlapping dots keep their colours.
				colour = mix(colour, rgb, step(coverage, cover))
				coverage = max(coverage, cover)
			}
		}

		return vec4(colour, coverage)
	}

	/**
	 * Level of the smoothed spectrum at a position from `bandLowHz` (0) to
	 * `bandHighHz` (1).
	 */
	const bandAt = (position: Node<'float'>) =>
		uSpectrum.sample(
			vec2(mix(float(bandLowU), float(bandHighU), position.clamp(0, 1)), 0.5)
		).r

	/** Palette index of a webcam colour, shifted by the music. */
	const toIndex = (colour: Node<'vec3'>) =>
		paletteIndex(colour).add(uIndexShift)

	/** Snaps an index to `shapes` tones, if set. */
	const snap = (index: Node<'float'>) => (shapes > 0 ? posterize(index) : index)

	/**
	 * The palette colour at an index, and the level of its frequency band: dark,
	 * cool areas follow the bass, bright, warm ones the highs. The band also
	 * brightens the colour.
	 */
	const tone = (index: Node<'float'>) => {
		const band = bandAt(index)
		return { rgb: paletteColour(index).mul(band.mul(bandGlow).add(1)), band }
	}

	/**
	 * Snaps a palette index to `shapes` + 1 levels. Each step between levels
	 * takes up `shapeSoftness` of the gap, so tones shade into each other a
	 * little instead of cutting hard.
	 */
	const posterize = (index: Node<'float'>) => {
		const scaled = index.clamp(0, 1).mul(shapes)
		const level = floor(scaled)
		const halfStep = shapeSoftness / 2
		return level
			.add(smoothstep(0.5 - halfStep, 0.5 + halfStep, scaled.sub(level)))
			.div(shapes)
	}

	const stops = (palettes?.[0] ?? palette).map((colour) =>
		uniform(new Color(colour))
	)

	if (palettes && palettes.length > 1) {
		const colours = palettes.map((p) => p.map((c) => new Color(c)))
		let elapsed = 0

		useTask((delta) => {
			elapsed += delta
			const cycle = Math.floor(elapsed / paletteSeconds)
			const from = colours[cycle % colours.length]
			const to = colours[(cycle + 1) % colours.length]
			// Ease in and out, so each blend starts and settles gently.
			const t = (elapsed % paletteSeconds) / paletteSeconds
			const eased = t * t * (3 - 2 * t)
			for (let i = 0; i < stops.length; i += 1) {
				stops[i].value.lerpColors(from[i], to[i], eased)
			}
		})
	}

	/**
	 * Places a colour along the palette (0..1) by brightness, nudged by warmth
	 * (red minus blue), so a face and a blue shirt land on different colours.
	 * The webcam rarely reaches pure black or white, so its usual range is
	 * stretched to fill the gradient.
	 */
	const paletteIndex = (colour: Node<'vec3'>) => {
		const luma = dot(colour, vec3(0.299, 0.587, 0.114))
		const warmth = colour.r.sub(colour.b)
		return smoothstep(0.08, 0.7, luma.add(warmth.mul(0.35)))
	}

	/** The palette colour at an index; past either end it holds the end colour. */
	const paletteColour = (index: Node<'float'>) => {
		const [c0, c1, c2, c3] = stops
		return mix(
			mix(
				mix(c0, c1, smoothstep(0, 0.4, index)),
				c2,
				smoothstep(0.35, 0.7, index)
			),
			c3,
			smoothstep(0.65, 1, index)
		)
	}

	// The other blob modes, and the crossfade between them.
	const warp =
		modes && style === 'blobs'
			? createWarpModes({ levels, aspect: width / height })
			: undefined
	const smoke =
		modes && style === 'blobs'
			? createSmokeLayer({
					renderer,
					latestFrame: uLatestFrame,
					blocks: uResolution.div(uPixelSize),
					toIndex,
					levels,
					aspect: width / height,
				})
			: undefined

	/** Each blob mode, as `vec4(colour, coverage)` at a surface UV. */
	const blobLayer = (coord: Node<'vec2'>) => {
		const { rgb, alpha } = sampleBlobs(coord)
		return vec4(rgb, alpha)
	}
	const modeLayers: ((coord: Node<'vec2'>) => Node<'vec4'>)[] =
		warp && smoke
			? [
					blobLayer,
					(coord) => {
						const e = smoke.sample(coord)
						return vec4(
							tone(snap(e.r)).rgb,
							smoothstep(smokeEdge, smokeSolid, e.a)
						)
					},
					sampleDots,
					(coord) => blobLayer(warp.kaleidoscope(coord)),
					(coord) => blobLayer(warp.ripples(coord)),
					(coord) => {
						// Wider bumps and no band swell: a smoother field with fewer
						// peaks, so fewer, rounder rings.
						const blobs = sampleBlobs(coord, float(contourSpread))
						const { index, alpha } = warp.contours(blobs.rawField, blobs.index)
						return vec4(tone(index).rgb, alpha)
					},
				]
			: [blobLayer]

	/** Index of the kaleidoscope in `modeLayers`. */
	const kaleidoscopeMode = 3
	const weights =
		modeLayers.length > 1
			? createModeSwitcher(modeLayers.length, levels, (mode) => {
					if (mode === kaleidoscopeMode) warp?.reshuffle()
				})
			: undefined

	/**
	 * The modes blended by their weights. Only modes with weight are drawn,
	 * so at most two cost anything, during a crossfade.
	 */
	const sampleLayers = (coord: Node<'vec2'>) => {
		if (!weights) return blobLayer(coord)

		// Colour premultiplied by weight in xyz, total weight in w.
		const sum = vec4(0).toVar()
		modeLayers.forEach((layer, i) => {
			const weight = weights[i]
			If(weight.greaterThan(0), () => {
				const frame = layer(coord)
				const w = frame.a.mul(weight)
				sum.addAssign(vec4(frame.rgb.mul(w), w))
			})
		})
		return vec4(sum.xyz.div(max(sum.w, 1e-4)), sum.w)
	}

	// Visible material: webcam where there's motion, material colour elsewhere.
	const material = new MeshStandardNodeMaterial()
	material.colorNode = Fn(() => {
		const fromCenter = coverage
			? uv()
					.sub(0.5)
					.div(vec2(...coverage))
			: uv().sub(0.5)
		const frame =
			style === 'blobs'
				? sampleLayers(fromCenter.add(0.5))
				: uLatestFrame.sample(fromCenter.add(0.5))
		// History can pass 1 on a kick; that only matters to the blob field.
		const amount = frame.a.min(1).mul(uStrength)

		if (!coverage) return mix(materialColor, frame.rgb, amount)

		const edge = max(fromCenter.x.abs(), fromCenter.y.abs())
		const fade = smoothstep(0.3, 0.5, edge).oneMinus()
		return mix(materialColor, frame.rgb, amount.mul(fade))
	})()

	$effect(() => {
		return () => {
			readTarget.dispose()
			writeTarget.dispose()
			motionMaterial.dispose()
			material.dispose()
			spectrumTexture.dispose()
			smoke?.dispose()
		}
	})

	return material
}
