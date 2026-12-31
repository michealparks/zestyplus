import {
	InstancedBufferAttribute,
	Sprite,
	SpriteNodeMaterial,
} from 'three/webgpu'
import {
	cameraPosition,
	color,
	float,
	fract,
	instancedBufferAttribute,
	max,
	smoothstep,
	time,
	uv,
	vec2,
	vec3,
} from 'three/tsl'

// Specks drifting in the water, the "marine snow" that fills real underwater
// footage. They fill a box around the camera and wrap round as it moves, all
// on the GPU, so there's nothing to update each frame. The scene's fog dims
// the distant ones like everything else.

// ---- Tuning ----
const count = 4000
/** The box of water around the camera they fill. */
const box = vec3(44, 26, 44)
/** Slow sinking, in units a second. */
const sinkSpeed = 0.08
const minSize = 0.012
const maxSize = 0.05
const opacity = 0.4
const tint = color('#d6ece4')

export const createParticles = () => {
	const base = new Float32Array(count * 3)
	const size = new Float32Array(count)
	const phase = new Float32Array(count)
	for (let i = 0; i < count; i += 1) {
		base[i * 3] = Math.random()
		base[i * 3 + 1] = Math.random()
		base[i * 3 + 2] = Math.random()
		// Mostly fine, with the odd bigger flake.
		size[i] = minSize + Math.random() ** 3 * (maxSize - minSize)
		phase[i] = Math.random() * Math.PI * 2
	}

	const baseNode = instancedBufferAttribute<'vec3'>(
		new InstancedBufferAttribute(base, 3),
		'vec3'
	)
	const phaseNode = instancedBufferAttribute<'float'>(
		new InstancedBufferAttribute(phase, 1),
		'float'
	)
	const sizeAttribute = new InstancedBufferAttribute(size, 1)

	// Each sinks and sways a little on its own.
	const sway = vec3(
		time.mul(0.21).add(phaseNode).sin().mul(0.4),
		time.mul(sinkSpeed).negate(),
		time.mul(0.17).add(phaseNode.mul(1.7)).cos().mul(0.4)
	)
	// Place in the box, measured from the camera: -0.5 to 0.5 on each axis.
	const place = fract(
		baseNode.add(sway.sub(cameraPosition).div(box)).add(0.5)
	).sub(0.5)

	const material = new SpriteNodeMaterial({
		transparent: true,
		depthWrite: false,
	})
	material.positionNode = cameraPosition.add(place.mul(box))
	material.scaleNode = instancedBufferAttribute<'float'>(sizeAttribute, 'float')
	material.colorNode = tint

	// A soft round speck, fading out at the box's edges so none pop, and
	// right by the camera so none smear across the lens.
	const dot = smoothstep(0.5, 0, uv().distance(vec2(0.5)))
	const reach = place.abs()
	const edge = float(0.5).sub(max(reach.x, max(reach.y, reach.z)))
	const edgeFade = smoothstep(0, 0.08, edge)
	const nearFade = smoothstep(0.6, 2, place.mul(box).length())
	material.opacityNode = dot.mul(edgeFade).mul(nearFade).mul(opacity)

	const sprite = new Sprite(material)
	sprite.count = count
	sprite.frustumCulled = false

	return {
		sprite,
		/** The sprite geometry is shared by every sprite, so only the material goes. */
		dispose: () => material.dispose(),
	}
}
