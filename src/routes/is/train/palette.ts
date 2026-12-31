import {
	Fn,
	agxToneMapping,
	convertToTexture,
	float,
	floor,
	luminance,
	mix,
	saturation,
	screenCoordinate,
	screenSize,
	smoothstep,
	sRGBTransferEOTF,
	sRGBTransferOETF,
	step,
	uniform,
	vec2,
	vec3,
	vec4,
} from 'three/tsl'
import { bayer16 } from 'three/addons/tsl/math/Bayer.js'
import type Node from 'three/src/nodes/core/Node.js'

/*
 * Draws the scene in a handful of flat colours, with an ordered dither where
 * one shade gives way to the next. Cool shades for the moonlit world, warm
 * ones for the window light; both ramps share the same black.
 *
 * The colours are screen (sRGB) values. The route has to turn tone mapping
 * off, since this does its own, and the shared finish's grade is undone here
 * so the colours on screen are exactly these.
 */

/** A screen colour from hex, kept in sRGB rather than converted to linear. */
const shade = (hex: string) => {
	const n = parseInt(hex.slice(1), 16)
	return vec3((n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255)
}
const black = shade('#05070f')
const coolRamp = [black, shade('#16224a'), shade('#3d5f94'), shade('#cdd9f2')]
const warmRamp = [black, shade('#4d2412'), shade('#de8a2e'), shade('#ffe4ad')]

/** Size of a screen block, in device pixels. */
export const blockSize = uniform(3)
/** Brightens the scene before it's mapped, so the night isn't all black. */
export const exposure = uniform(2.2)
/**
 * How far red has to lead to use the warm ramp. It must lead green as well
 * as blue, or the green trees would count as warm.
 */
const warmStart = 0.04
const warmFull = 0.14

/** Must match the shared finish's grade, which this undoes. */
const gradeContrast = 1.05
const gradeSaturation = 1.08
const midGrey = 0.18

/** The ramp's colour at whole-number index 0–3. */
const pick = (ramp: Node<'vec3'>[], index: Node<'float'>) =>
	mix(
		mix(mix(ramp[0], ramp[1], step(0.5, index)), ramp[2], step(1.5, index)),
		ramp[3],
		step(2.5, index)
	)

export const paletteDither = (image: Node) => {
	const texture = convertToTexture(image)

	return Fn(() => {
		const block = floor(screenCoordinate.div(blockSize))
		const uv = block.add(0.5).mul(blockSize).div(screenSize)
		const linear = texture.sample(uv).rgb as Node<'vec3'>
		const toneMapped = agxToneMapping(linear, exposure) as Node<'vec3'>
		const screen = (sRGBTransferOETF(toneMapped) as Node<'vec3'>).toVar()

		// Two thresholds from the same pattern, offset so they don't line up.
		const threshold = bayer16(block).r
		const warmThreshold = bayer16(block.add(vec2(5, 11))).r

		const steps = float(coolRamp.length - 1)
		const position = luminance(screen).clamp(0, 1).mul(steps)
		const lower = floor(position)
		const index = lower.add(step(threshold, position.sub(lower)))

		const redLead = screen.r.sub(screen.b).min(screen.r.sub(screen.g).mul(2))
		const warmth = smoothstep(warmStart, warmFull, redLead)
		const warm = step(warmThreshold, warmth)
		const chosen = mix(pick(coolRamp, index), pick(warmRamp, index), warm)

		// Back to linear, then undo the grade: saturation, then contrast.
		const out = sRGBTransferEOTF(chosen)
		const desaturated = saturation(out, 1 / gradeSaturation)
		const ungraded = desaturated
			.max(0)
			.div(midGrey)
			.pow(vec3(1 / gradeContrast))
			.mul(midGrey)

		return vec4(ungraded, 1)
	})()
}
