import type { WebGPURenderer } from 'three/webgpu'
import {
	ClampToEdgeWrapping,
	HalfFloatType,
	LinearFilter,
	MeshBasicNodeMaterial,
	NoBlending,
	QuadMesh,
	RenderTarget,
	Vector4,
} from 'three/webgpu'
import {
	Fn,
	atan,
	cos,
	dot,
	exp,
	float,
	floor,
	fwidth,
	length,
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
import type TextureNode from 'three/src/nodes/accessors/TextureNode.js'
import { useTask } from '@threlte/core/webgpu'

/**
 * Fades a block's weight to exactly 0 before the edge of the (2 × reach + 1)²
 * neighbourhood it was sampled from. Blocks enter and leave the neighbourhood
 * as the lookup point crosses a block boundary; with any weight left at the
 * edge, the sum jumps there and the block grid shows through.
 */
export const reachWindow = (offset: Node<'vec2'>, reach: number) =>
	smoothstep(reach - 1, reach + 0.5, length(offset)).oneMinus()

/** Smoothed music levels, written each frame by the motion material. */
export interface Levels {
	/** Overall energy, 0..1. */
	energy: number
	/** Kick envelope, 0..1. */
	kick: number
	/** Hat envelope, 0..1. */
	hat: number
	/** True for the frame a kick lands. */
	kickHit: boolean
}

// ---- Smoke tuning ----

/** Smoke buffer size; low, since it's soft by design. */
const smokeWidth = 320
const smokeHeight = 240
/** How fast the current carries the smoke, in UV per second: at rest, energy. */
const smokeSpeed = 0.08
const smokeSpeedEnergy = 0.12
/** How fast the swirls change (per second): at rest, and with energy. */
const smokeChurn = 0.2
const smokeChurnEnergy = 0.5
/** Upward drift, relative to the swirls' speed. */
const smokeRise = 0.8
/** How strong the finer swirls are: at rest, and how much hats add. */
const smokeDetail = 0.45
const smokeDetailHat = 0.4
/** How fast smoke fades (per second): at rest, and how much energy slows it. */
const smokeDecay = 0.7
const smokeDecayEnergy = 0.3
/** How strongly the live movement feeds the smoke, and how much a kick adds. */
const smokeStamp = 0.45
const smokeStampKick = 0.1
/**
 * How far the smoke's colour leans away from the webcam's towards the bright
 * end of the palette, 0..1. Higher is more abstract.
 */
const smokeAbstract = 0.6
/** How quickly older smoke cools down the palette (per second), like flame. */
const smokeAgeing = 0.35
/**
 * Wisps: the live movement feeds the smoke only where a drifting pattern of
 * tongues passes, so it rises in flames rather than as a copy of your shape.
 * Fraction of the pattern that feeds, roughly.
 */
const smokeWisps = 0.55
/** How far the smoke spreads out each frame, in buffer pixels. */
const smokeDiffusion = 1.2

/**
 * Smoke: the movement feeds a feedback buffer in tongues rather than as a
 * copy of your shape, and a slow, swirling current carries it upwards. It is
 * born bright and cools down the palette as it rises and spreads, like flame.
 * The current is the curl of a sum of waves, so it swirls without bunching up
 * or thinning out. Energy speeds it up, hats add finer swirls. Stores
 * `vec4(paletteIndex, 0, 0, strength)`.
 */
export const createSmokeLayer = ({
	renderer,
	latestFrame,
	blocks,
	toIndex,
	levels,
	aspect,
}: {
	renderer: WebGPURenderer
	/** The motion pass's output: `vec4(blockColour, history)`. */
	latestFrame: TextureNode
	/** Blocks across and down. */
	blocks: Node<'vec2'>
	/** Palette index of a webcam colour, unsnapped. */
	toIndex: (colour: Node<'vec3'>) => Node<'float'>
	levels: Levels
	/** Width over height of the surface, so the swirls stay round. */
	aspect: number
}) => {
	const options = {
		type: HalfFloatType,
		minFilter: LinearFilter,
		magFilter: LinearFilter,
		wrapS: ClampToEdgeWrapping,
		wrapT: ClampToEdgeWrapping,
		depthBuffer: false,
	}
	let read = new RenderTarget(smokeWidth, smokeHeight, options)
	let write = new RenderTarget(smokeWidth, smokeHeight, options)

	/** How far the current moves the smoke this frame, in UV. */
	const uStep = uniform(0)
	/** Swirl phase, accumulated so a change in speed never makes it jump. */
	const uChurn = uniform(0)
	const uDetail = uniform(smokeDetail)
	const uDecay = uniform(1)
	const uStamp = uniform(smokeStamp)
	const uAgeing = uniform(0)

	const uPrev = texture(read.texture)
	const uSmoke = texture(write.texture)

	/**
	 * Velocity of the current: the curl of
	 * ψ = sin(5x + t) sin(5y − t) + detail × sin(11x − t) sin(9y + t) / 2,
	 * plus a steady rise.
	 */
	const current = (p: Node<'vec2'>) => {
		const t = uChurn
		const ax = p.x.mul(5).add(t)
		const ay = p.y.mul(5).sub(t)
		const bx = p.x.mul(11).sub(t.mul(1.3))
		const by = p.y.mul(9).add(t.mul(0.7))
		// (∂ψ/∂y, −∂ψ/∂x), scaled so the main swirls have speed about 1.
		const dPsiDy = sin(ax)
			.mul(cos(ay))
			.add(
				sin(bx)
					.mul(cos(by))
					.mul(uDetail.mul(9 / 10))
			)
		const dPsiDx = cos(ax)
			.mul(sin(ay))
			.add(
				cos(bx)
					.mul(sin(by))
					.mul(uDetail.mul(11 / 10))
			)
		return vec2(dPsiDy, dPsiDx.negate().add(smokeRise))
	}

	const material = new MeshBasicNodeMaterial()
	material.blending = NoBlending
	material.fragmentNode = Fn(() => {
		// Where this pixel's smoke came from: one step back along the current.
		const p = uv().mul(vec2(aspect, 1))
		const prevUv = uv().sub(current(p).mul(uStep).div(vec2(aspect, 1)))
		// Spread a little each frame, so trails soften as they rise.
		const texel = vec2(
			smokeDiffusion / smokeWidth,
			smokeDiffusion / smokeHeight
		)
		const prev = uPrev
			.sample(prevUv)
			.mul(0.4)
			.add(uPrev.sample(prevUv.add(vec2(texel.x, 0))).mul(0.15))
			.add(uPrev.sample(prevUv.sub(vec2(texel.x, 0))).mul(0.15))
			.add(uPrev.sample(prevUv.add(vec2(0, texel.y))).mul(0.15))
			.add(uPrev.sample(prevUv.sub(vec2(0, texel.y))).mul(0.15))
		const inside = step(0, prevUv.x)
			.mul(step(prevUv.x, 1))
			.mul(step(0, prevUv.y))
			.mul(step(prevUv.y, 1))

		// The live movement as a soft field over the nearest blocks.
		const base = uv().mul(blocks)
		const cell = floor(base)
		let field: Node<'float'> = float(0)
		let colour: Node<'vec3'> = vec3(0)
		let total: Node<'float'> = float(0)
		for (let y = -1; y <= 1; y += 1) {
			for (let x = -1; x <= 1; x += 1) {
				const centre = cell.add(vec2(x + 0.5, y + 0.5))
				const block = latestFrame.sample(centre.div(blocks))
				const offset = base.sub(centre)
				const falloff = exp(dot(offset, offset).mul(-1)).mul(
					reachWindow(offset, 1)
				)
				const weight = falloff.mul(min(block.a, 1))
				field = field.add(weight)
				colour = colour.add(block.rgb.mul(weight))
				total = total.add(falloff)
			}
		}
		// Interpolate the blocks' motion rather than summing it, so a patch
		// of steady motion stamps evenly, without a ripple at each block.
		const motion = field.div(max(total, 1e-4))

		// Tongues: warped waves drifting upwards, which gate where the
		// movement feeds the smoke.
		const t = uChurn.mul(4)
		const tongues = sin(
			p.x
				.mul(23)
				.add(sin(p.y.mul(7).sub(t.mul(1.3))))
				.add(t.mul(0.4))
		)
			.add(sin(p.x.mul(37).sub(p.y.mul(5)).sub(t.mul(0.9))).mul(0.6))
			.mul(0.3)
			.add(sin(p.y.mul(13).sub(t.mul(2.2))).mul(0.25))
			.add(0.5)
		const gate = smoothstep(1 - smokeWisps, 1.2 - smokeWisps, tongues)
		const stamp = smoothstep(0.1, 0.6, motion).mul(gate).mul(uStamp)

		// Born near the bright end, tinted by the webcam's colour.
		const fresh = mix(
			toIndex(colour.div(max(field, 1e-4))),
			float(1),
			smokeAbstract
		)

		// Blend towards whichever is stronger: the drifting smoke, or the
		// new stamp; softly, so their colours don't meet at a hard edge.
		const faded = prev.a.mul(uDecay).mul(inside)
		const takeNew = smoothstep(faded.sub(0.05), faded.add(0.05), stamp)
		const aged = max(prev.r.sub(uAgeing), 0)
		return vec4(mix(aged, fresh, takeNew), 0, 0, max(faded, stamp))
	})()

	const quad = new QuadMesh(material)

	useTask((delta) => {
		const { energy, kick, hat } = levels
		uStep.value = delta * (smokeSpeed + smokeSpeedEnergy * energy)
		uChurn.value += delta * (smokeChurn + smokeChurnEnergy * energy)
		uDetail.value = smokeDetail + smokeDetailHat * hat
		uDecay.value = Math.exp(-delta * (smokeDecay - smokeDecayEnergy * energy))
		uStamp.value = smokeStamp + smokeStampKick * kick
		uAgeing.value = delta * smokeAgeing

		uPrev.value = read.texture
		const target = renderer.getRenderTarget()
		renderer.setRenderTarget(write)
		quad.render(renderer)
		renderer.setRenderTarget(target)

		uSmoke.value = write.texture
		;[read, write] = [write, read]
	})

	return {
		/** `vec4(paletteIndex, 0, 0, strength)` at a surface UV. */
		sample: (coord: Node<'vec2'>) => uSmoke.sample(coord),
		dispose: () => {
			read.dispose()
			write.dispose()
			material.dispose()
		},
	}
}

// ---- Mode switching ----

/** How long each mode lasts before the next switch, in seconds. */
const modeMinSeconds = 10
const modeMaxSeconds = 10
/** Once due, how long to wait for a kick to switch on before switching anyway. */
const modeKickWait = 1
/** Crossfade between modes, in seconds. */
const modeFadeSeconds = 1.5

/**
 * Picks a mode at random every 10 seconds, switching on a kick when there
 * is one, and crossfades to it. Returns one weight per mode; they always add
 * up to 1, and at most two are above 0 (during a crossfade).
 */
export const createModeSwitcher = (
	count: number,
	levels: Levels,
	/** Called as a mode starts fading in. */
	onStart?: (mode: number) => void
) => {
	const weights = Array.from({ length: count }, () => uniform(0))
	const nextDelay = () =>
		modeMinSeconds + Math.random() * (modeMaxSeconds - modeMinSeconds)

	let current = Math.floor(Math.random() * count)
	let target = current
	let fade = 1
	let untilSwitch = nextDelay()

	const setWeights = (amount: number) => {
		for (const weight of weights) weight.value = 0
		weights[current].value += 1 - amount
		weights[target].value += amount
	}
	setWeights(0)
	onStart?.(current)

	useTask((delta) => {
		untilSwitch -= delta

		if (
			fade >= 1 &&
			untilSwitch <= 0 &&
			(levels.kickHit || untilSwitch < -modeKickWait)
		) {
			// Any mode but the current one.
			target = (current + 1 + Math.floor(Math.random() * (count - 1))) % count
			fade = 0
			untilSwitch = nextDelay()
			onStart?.(target)
		}

		if (fade < 1) {
			fade = Math.min(1, fade + delta / modeFadeSeconds)
			setWeights(fade * fade * (3 - 2 * fade))
			if (fade >= 1) {
				current = target
				setWeights(0)
			}
		}
	})

	return weights
}

// ---- Kaleidoscope, ripples and contours ----

/** Kaleidoscope: the fewest and most mirrored wedges, picked at random. */
const kaleidoMinSegments = 5
const kaleidoMaxSegments = 8
/** Kaleidoscope spin, in radians per second: at rest, and with energy. */
const kaleidoSpin = 0.05
const kaleidoSpinEnergy = 0.5

/** Ripples: how many can spread at once; a new one replaces the oldest. */
const rippleCount = 4
/** Ripples: shortest gap between two, in seconds. */
const rippleMinGap = 0.3
/** Ripples: gap between them when no kicks come, in seconds. */
const rippleIdleGap = 2.5
/** Ripples: how fast the rings spread, in surface heights per second. */
const rippleSpeed = 0.35
/** Ripples: wavelength of the rings, and width of the band they fill (UV). */
const rippleWavelength = 0.06
const rippleWidth = 0.08
/** Ripples: how fast a ripple dies away (per second). */
const rippleFade = 0.9
/** Ripples: how far the strongest wave bends the blobs (UV). */
const rippleBend = 0.02
/** Ripples: strength at rest, and how much energy adds. */
const rippleStrength = 0.6
const rippleStrengthEnergy = 0.4

/** Contours: lines per unit of blob field. */
const contourDensity = 2
/** Contours: how fast the lines ripple (per second): at rest, energy, kick. */
const contourSpeed = 0.08
const contourSpeedEnergy = 0.35
const contourSpeedKick = 0.5
/** Contours: line width in pixels, at rest and on a kick. */
const contourWidth = 1.2
const contourKickWidth = 0.6
/** Contours: how faintly the blobs fill in between the lines. */
const contourFill = 0.12
/**
 * Contours: how far along the palette the colour moves per unit of field, so
 * it shades smoothly from the edges inwards.
 */
const contourHueStep = 0.12

/**
 * Three more experimental takes on the blob field. Each either bends the
 * coordinate the blobs are sampled at (kaleidoscope, ripples) or redraws the
 * field (contours).
 */
export const createWarpModes = ({
	levels,
	aspect,
}: {
	levels: Levels
	/** Width over height of the surface. */
	aspect: number
}) => {
	const uSegments = uniform(6)
	const uSpin = uniform(0)
	const uContourPhase = uniform(0)
	const uContourWidth = uniform(contourWidth)

	/** Each ripple: `vec4(x, y, age, strength)`; strength 0 is unused. */
	const rippleUniforms = Array.from({ length: rippleCount }, () =>
		uniform(new Vector4(0.5, 0.5, 0, 0))
	)
	let nextRipple = 0
	let sinceRipple = Infinity

	const dropRipple = () => {
		const ripple = rippleUniforms[nextRipple].value
		ripple.set(
			0.25 + Math.random() * 0.5,
			0.25 + Math.random() * 0.5,
			0,
			rippleStrength + rippleStrengthEnergy * levels.energy
		)
		nextRipple = (nextRipple + 1) % rippleCount
		sinceRipple = 0
	}

	/** A gentler kick for the contours, so they swell rather than jump. */
	let softKick = 0

	useTask((delta) => {
		const { energy, kick } = levels
		softKick +=
			(kick - softKick) * (1 - Math.exp(-delta * (kick > softKick ? 10 : 3)))

		for (const ripple of rippleUniforms) ripple.value.z += delta
		sinceRipple += delta
		if (
			sinceRipple > rippleIdleGap ||
			(levels.kickHit && sinceRipple > rippleMinGap)
		) {
			dropRipple()
		}

		uSpin.value += delta * (kaleidoSpin + kaleidoSpinEnergy * energy)
		uContourPhase.value +=
			delta *
			(contourSpeed + contourSpeedEnergy * energy + contourSpeedKick * softKick)
		uContourWidth.value = contourWidth + contourKickWidth * softKick
	})

	/**
	 * Folds a surface UV into one mirrored wedge around the centre, turned by
	 * the spin.
	 */
	const kaleidoscope = (coord: Node<'vec2'>) => {
		const p = coord.sub(0.5).mul(vec2(aspect, 1))
		const segment = float(Math.PI * 2).div(uSegments)
		const angle = atan(p.y, p.x).add(uSpin)
		// Wrap into one wedge, then mirror it so neighbouring wedges meet.
		const wrapped = angle.sub(segment.mul(floor(angle.div(segment))))
		const folded = wrapped.sub(segment.mul(0.5)).abs()
		const radius = length(p)
		return vec2(cos(folded), sin(folded))
			.mul(radius)
			.div(vec2(aspect, 1))
			.add(0.5)
	}

	/**
	 * Bends the blobs like water: each ripple's rings spread from where it
	 * dropped, pushing the lookup outwards and back along each wave.
	 */
	const ripples = (coord: Node<'vec2'>) => {
		let offset: Node<'vec2'> = vec2(0)
		for (const ripple of rippleUniforms) {
			const d = coord.sub(ripple.xy).mul(vec2(aspect, 1))
			const distance = length(d)
			// Distance behind the spreading front.
			const behind = distance.sub(ripple.z.mul(rippleSpeed))
			const wave = sin(behind.mul((Math.PI * 2) / rippleWavelength))
				.mul(exp(behind.mul(behind).div(-2 * rippleWidth * rippleWidth)))
				.mul(exp(ripple.z.mul(-rippleFade)))
				.mul(ripple.w)
			offset = offset.add(d.div(max(distance, 1e-4)).mul(wave.mul(rippleBend)))
		}
		return coord.add(offset.div(vec2(aspect, 1)))
	}

	/**
	 * Redraws the blob field as topographic lines that drift slowly with the
	 * music. The colour shades along the palette from the edges inwards.
	 */
	const contours = (field: Node<'float'>, index: Node<'float'>) => {
		const level = field.mul(contourDensity).sub(uContourPhase)
		const offset = level.fract()
		const distance = min(offset, offset.oneMinus())
		const line = smoothstep(
			float(0),
			fwidth(level).mul(uContourWidth),
			distance
		).oneMinus()
		// No lines where there's no movement, where the field is flat.
		const mask = smoothstep(0.05, 0.25, field)
		return {
			index: index.add(field.mul(contourHueStep)),
			alpha: max(line, float(contourFill)).mul(mask),
		}
	}

	return {
		kaleidoscope,
		ripples,
		contours,
		/** Picks a new wedge count; call as the kaleidoscope starts. */
		reshuffle: () => {
			uSegments.value =
				kaleidoMinSegments +
				Math.floor(
					Math.random() * (kaleidoMaxSegments - kaleidoMinSegments + 1)
				)
		},
	}
}
