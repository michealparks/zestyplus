import {
	MeshBasicNodeMaterial,
	MeshPhysicalNodeMaterial,
	MeshStandardNodeMaterial,
	type MeshStandardMaterial,
} from 'three/webgpu'
import {
	abs,
	float,
	instanceIndex,
	length,
	max,
	mix,
	reflector,
	smoothstep,
	texture,
	uv,
	vec2,
	vec3,
} from 'three/tsl'
import { hashBlur } from 'three/addons/tsl/display/hashBlur.js'
import { createStatic } from './static'

// Where the picture tube sits in the model's texture atlas. Its UV island
// maps almost orthographically onto the glass, so it doubles as screen space.
const screenMin = vec2(0.667, 0.782)
const screenSize = vec2(0.268, 0.212)
const screenAspect = 1.28

/**
 * The model's own PBR material, with the picture tube turned into glossy
 * glass that emits audio-driven static.
 */
export const createTvMaterial = (source: MeshStandardMaterial) => {
	const screenUV = uv().sub(screenMin).div(screenSize)

	// Rounded-rectangle mask for the tube, inset from the rubber surround.
	const p = screenUV.sub(0.5).mul(vec2(screenAspect, 1))
	const radius = 0.14
	const half = vec2(screenAspect / 2 - 0.03, 0.47)
	const d = length(max(abs(p).sub(half.sub(radius)), 0)).sub(radius)
	const mask = smoothstep(0.01, -0.01, d)

	const { node, uniforms } = createStatic(screenUV, instanceIndex.toFloat())

	const material = new MeshPhysicalNodeMaterial()
	material.map = source.map
	material.normalMap = source.normalMap
	material.normalScale.copy(source.normalScale)
	material.aoMap = source.aoMap
	material.metalnessMap = source.metalnessMap
	material.metalness = source.metalness
	material.side = source.side

	const roughness = source.roughnessMap
		? texture(source.roughnessMap).g.mul(source.roughness)
		: float(source.roughness)
	material.roughnessNode = mix(roughness, float(0.08), mask)
	material.clearcoatNode = mask
	material.clearcoatRoughness = 0.03
	material.emissiveNode = node.mul(mask)

	return { material, uniforms }
}

/** Soft dark blob under the cabinet to ground it on the floor. */
export const createContactShadowMaterial = () => {
	const material = new MeshBasicNodeMaterial()
	const d = length(uv().sub(0.5).mul(2))
	material.colorNode = vec3(0)
	material.opacityNode = smoothstep(1, 0.1, d).pow(2).mul(0.35)
	material.transparent = true
	material.depthWrite = false
	return material
}

/**
 * Semi-gloss floor that picks up a soft, blurred reflection of the scene, so
 * the glowing screens smear across it like light on polished concrete. Add
 * `reflection.target` to the floor mesh so the mirror plane follows it.
 */
export const createFloorMaterial = () => {
	const reflection = reflector({ resolutionScale: 0.5, bounces: false })

	const material = new MeshStandardNodeMaterial()
	material.color.set('#2a2a30')
	material.roughness = 0.6

	// Blur so it reads as a sheen rather than a mirror, and keep it faint;
	// only the bright screens really show up in it.
	const blurred = hashBlur(reflection, float(0.025), { repeats: float(24) })
	material.emissiveNode = blurred.rgb.mul(0.35)

	return { material, reflection }
}
