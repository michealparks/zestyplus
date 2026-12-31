import {
	DoubleSide,
	MeshBasicNodeMaterial,
	Vector3,
	type Color,
} from 'three/webgpu'
import {
	attribute,
	dot,
	mix,
	normalView,
	normalWorld,
	positionViewDirection,
	smoothstep,
	uniform,
	vec3,
} from 'three/tsl'

// Soft cartoon shading, like a frame of an animated film: light falls across
// the food in three gentle steps, with cool, colourful shadows, and a thin glow
// along the upper edges lifts it off the black background. It's all worked out
// here, so the scene needs no lights.

/** Where the light comes from: above, to the left, and in front. */
const lightDirection = new Vector3(-6, 10, 8).normalize()

/** How each step tints the food's own colour. */
const shadowTint = vec3(0.52, 0.47, 0.68)
const lightTint = vec3(1.22, 1.17, 1.06)

/** Strength of the glow along the upper edges. */
const rimStrength = 0.9
/** How far the glow goes from the food's own colour to white, 0 to 1. */
const rimWhiteness = 0.35

/**
 * The models' colours are very dark: their white is a mid-grey. Brightens them,
 * the darkest the most, without changing their hue.
 */
export const brighten = (color: Color) => {
	const brightest = Math.max(color.r, color.g, color.b, 0.001)
	const target = Math.min(1.4 * Math.pow(brightest, 0.6), 0.95)
	return new Vector3(color.r, color.g, color.b).multiplyScalar(
		target / brightest
	)
}

/** Shades geometry by the colours in its `color` attribute. */
export const createCartoonMaterial = () => {
	const base = attribute<'vec3'>('color', 'vec3')

	// From 0, facing away from the light, to 1, facing it.
	const facing = dot(normalWorld, uniform(lightDirection)).mul(0.5).add(0.5)
	const shaded = mix(
		mix(base.mul(shadowTint), base, smoothstep(0.32, 0.48, facing)),
		base.mul(lightTint),
		smoothstep(0.68, 0.86, facing)
	)

	const edge = dot(normalView, positionViewDirection).clamp(0, 1).oneMinus()
	const rim = smoothstep(0.35, 0.9, edge)
		.mul(smoothstep(-0.2, 0.6, normalWorld.y))
		.mul(rimStrength)

	const material = new MeshBasicNodeMaterial({ side: DoubleSide })
	material.colorNode = shaded.add(mix(base, vec3(1), rimWhiteness).mul(rim))
	return material
}
