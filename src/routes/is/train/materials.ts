import {
	BoxGeometry,
	CylinderGeometry,
	DataTexture,
	EquirectangularReflectionMapping,
	ExtrudeGeometry,
	FloatType,
	Group,
	LinearSRGBColorSpace,
	Mesh,
	MeshPhysicalNodeMaterial,
	MeshStandardMaterial,
	MeshStandardNodeMaterial,
	RGBAFormat,
	Shape,
	Vector3,
	type Material,
	type Object3D,
	type UniformNode,
} from 'three/webgpu'
import {
	abs,
	color,
	mix,
	mx_noise_float,
	mx_worley_noise_vec2,
	cross,
	dFdx,
	dFdy,
	dot,
	exp,
	fwidth,
	length,
	normalView,
	positionView,
	sign,
	normalLocal,
	oneMinus,
	positionLocal,
	positionWorld,
	smoothstep,
	step,
	vec3,
} from 'three/tsl'

/** Direction the moonlight comes from, shared with the scene's light. */
export const moonPosition = new Vector3(-5, 8, 5)

/**
 * A dim night sky for glossy surfaces to reflect: a dark blue dome, a
 * faint glow at the horizon, near-black ground, and the moon.
 */
const createNightEnvironment = () => {
	const width = 256
	const height = 128
	const data = new Float32Array(width * height * 4)
	const moon = moonPosition.clone().normalize()
	const dir = new Vector3()

	for (let j = 0; j < height; j += 1) {
		// DataTextures aren't flipped, so row 0 is the bottom of the sky.
		const elevation = ((j + 0.5) / height - 0.5) * Math.PI
		for (let i = 0; i < width; i += 1) {
			const phi = ((i + 0.5) / width - 0.5) * Math.PI * 2
			dir.set(
				Math.cos(elevation) * Math.cos(phi),
				Math.sin(elevation),
				Math.cos(elevation) * Math.sin(phi)
			)

			let r: number, g: number, b: number
			if (dir.y > 0) {
				const horizon = Math.pow(1 - dir.y, 4)
				r = 0.008 + horizon * 0.02
				g = 0.011 + horizon * 0.022
				b = 0.03 + horizon * 0.03
			} else {
				r = g = b = 0.003
			}

			const angle = dir.angleTo(moon)
			const disc = angle < 0.03 ? 6 : 0
			const halo = Math.exp(-angle * 12) * 0.25
			r += disc + halo * 0.8
			g += disc + halo * 0.85
			b += disc + halo

			const k = (j * width + i) * 4
			data[k] = r
			data[k + 1] = g
			data[k + 2] = b
			data[k + 3] = 1
		}
	}

	const texture = new DataTexture(data, width, height, RGBAFormat, FloatType)
	texture.mapping = EquirectangularReflectionMapping
	texture.colorSpace = LinearSRGBColorSpace
	texture.needsUpdate = true
	return texture
}

const nightEnvironment = createNightEnvironment()

const sourceColor = (material: Material) =>
	(material as MeshStandardMaterial).color?.clone()

/** Clear-coated paint: a glossy layer over the body colour. */
const createPaint = (source: Material) =>
	new MeshPhysicalNodeMaterial({
		color: sourceColor(source),
		roughness: 0.4,
		metalness: 0,
		clearcoat: 1,
		clearcoatRoughness: 0.06,
		envMap: nightEnvironment,
	})

const createUndercarriage = (source: Material) =>
	new MeshStandardNodeMaterial({
		color: sourceColor(source),
		roughness: 0.45,
		metalness: 0.6,
		envMap: nightEnvironment,
	})

/** Colour of the lit interior seen through the windows. */
const interiorColor = color('#FFC46B')

/**
 * The model's black material covers rubber, trim and glass. Everything
 * above the skirt is glass, so it's made glossy, and the side windows glow
 * with the car's own `glow` uniform.
 */
const createGlass = (
	source: Material,
	glow: UniformNode<'float', number>,
	xMin: number,
	xMax: number
) => {
	const material = new MeshPhysicalNodeMaterial({
		color: sourceColor(source),
		metalness: 0,
		envMap: nightEnvironment,
	})
	const p = positionLocal
	const glassy = step(0.9, p.y)
	const sideWindow = step(0.85, abs(p.z))
		.mul(step(0.91, p.y))
		.mul(step(p.y, 1.31))
		.mul(step(xMin, p.x))
		.mul(step(p.x, xMax))

	material.roughnessNode = mix(0.7, 0.04, glassy)
	material.emissiveNode = interiorColor.mul(glow).mul(sideWindow)
	return material
}

/** Where the side windows run along each model, in its local x. */
export const headWindow = { min: -2.98, max: 5.28 }
export const carWindow = { min: -5.28, max: 5.28 }

const trainMaterials = new Map<Material, Material>()
const trainMaterialNames = new Set([
	'Black',
	'White',
	'Blue',
	'DarkBlue',
	'Grey',
])

/**
 * Swaps a train car's flat glTF colours for paint, metal and glass. Paint
 * and metal are shared by every car; each car gets its own glass so its
 * windows can follow their own band of the music.
 */
export const dressTrain = (
	root: Object3D,
	glow: UniformNode<'float', number>,
	window: { min: number; max: number }
) => {
	let glass: Material | undefined

	root.traverse((object) => {
		const mesh = object as Mesh
		if (!mesh.isMesh) return

		const source = mesh.material as Material
		const name = source.name

		// Already dressed, or not one of the model's materials.
		if (!trainMaterialNames.has(name)) return

		if (name === 'Black') {
			glass ??= createGlass(source, glow, window.min, window.max)
			mesh.material = glass
			return
		}

		let material = trainMaterials.get(source)
		if (!material) {
			material =
				name === 'Grey' ? createUndercarriage(source) : createPaint(source)
			trainMaterials.set(source, material)
		}
		mesh.material = material
	})
}

/** Steel rails, rusty on the sides and polished by wheels on top. */
const createRails = () => {
	const material = new MeshStandardNodeMaterial({ envMap: nightEnvironment })
	const top = step(0.06, positionLocal.y).mul(step(0.7, normalLocal.y))
	material.colorNode = mix(color('#3b332c'), color('#b4b4b4'), top)
	material.metalnessNode = mix(0.6, 1, top)
	material.roughnessNode = mix(0.7, 0.18, top)
	return material
}

/** Weathered wooden sleepers, with grain running along each one. */
const createSleepers = () => {
	const material = new MeshStandardNodeMaterial({ roughness: 0.9 })
	const grain = mx_noise_float(positionWorld.mul(vec3(30, 30, 1.5)))
		.mul(0.5)
		.add(0.5)
	material.colorNode = mix(color('#22180f'), color('#3f2d1f'), grain)
	return material
}

const rails = createRails()
const sleepers = createSleepers()

/** Gives the track real steel and wood. The materials are shared. */
export const dressTrack = (root: Object3D) => {
	root.traverse((object) => {
		const mesh = object as Mesh
		if (!mesh.isMesh) return
		const name = (mesh.material as Material).name
		if (name === 'Wood') mesh.material = sleepers
		else if (name === 'Steel') mesh.material = rails
	})
}

/** Length of one track piece. */
export const trackLength = 18

/** The raised gravel bed the sleepers sit in, one track piece long. */
const ballastGeometry = (() => {
	const shape = new Shape()
	shape.moveTo(-1.7, -0.16)
	shape.lineTo(1.7, -0.16)
	shape.lineTo(0.95, -0.05)
	shape.lineTo(-0.95, -0.05)
	shape.closePath()

	const geometry = new ExtrudeGeometry(shape, {
		depth: trackLength,
		bevelEnabled: false,
	})
	// Run the extrusion along the track.
	geometry.rotateY(Math.PI / 2)
	geometry.translate(-trackLength / 2, 0, 0)
	return geometry
})()

/** How many stones fit across one unit, and how domed they look. */
const stonesPerUnit = 22
const stoneBump = 0.015

/**
 * Packed ballast: stones of varied tone with dark gaps between them,
 * shaded as if domed. Rust stains the stones along the rails, oil darkens
 * them between the rails, and the foot of the slope settles into the dirt.
 * Detail fades with distance, before the stones get smaller than a pixel.
 */
const ballastMaterial = (() => {
	const material = new MeshStandardNodeMaterial({ roughness: 0.95 })
	const p = positionWorld.mul(stonesPerUnit)

	// Distance to the nearest and second-nearest stone centre: their
	// difference is small at the gaps between stones.
	const worley = mx_worley_noise_vec2(p)
	const stone = smoothstep(0, 0.35, worley.y.sub(worley.x))

	const pixelFootprint = length(fwidth(p))
	const detail = oneMinus(smoothstep(0.4, 1.2, pixelFootprint))

	const tone = mx_noise_float(p.mul(0.6)).mul(0.5).add(0.5)
	const stoneColor = mix(color('#2e2b28'), color('#5f5a53'), tone)
	const surface = mix(
		color('#2a2724'),
		mix(color('#0a0908'), stoneColor, stone),
		detail
	)

	const z = abs(positionLocal.z)
	const rust = exp(z.sub(0.54).mul(9).pow(2).negate()).mul(0.6)
	const oil = oneMinus(smoothstep(0.25, 0.5, z)).mul(0.35)
	const foot = smoothstep(-0.16, -0.11, positionLocal.y)

	material.colorNode = mix(
		color('#0d0c0a'),
		mix(surface, color('#4a3526'), rust).mul(oneMinus(oil)),
		foot
	)

	// Bump the normal by the stone height, as BumpMapNode does for textures.
	const height = stone.mul(stoneBump).mul(detail)
	const dpdx = dFdx(positionView)
	const dpdy = dFdy(positionView)
	const r1 = cross(dpdy, normalView)
	const r2 = cross(normalView, dpdx)
	const det = dot(dpdx, r1)
	const gradient = sign(det).mul(r1.mul(dFdx(height)).add(r2.mul(dFdy(height))))
	material.normalNode = abs(det).mul(normalView).sub(gradient).normalize()

	return material
})()

/** Ground with patches of dirt and fine grain, so its motion reads. */
export const groundMaterial = (() => {
	const material = new MeshStandardNodeMaterial({ roughness: 1 })
	const p = positionWorld.xz
	const patches = mx_noise_float(p.mul(0.08)).mul(0.5).add(0.5)
	const grain = mx_noise_float(p.mul(2.5)).mul(0.5).add(0.5)
	material.colorNode = mix(
		color('#070807'),
		color('#17150f'),
		patches.mul(0.7).add(grain.mul(0.3))
	)
	return material
})()

/** Dark, oily overhead wire. */
const wireMetal = new MeshStandardNodeMaterial({
	color: '#2a2a2a',
	roughness: 0.5,
	metalness: 0.8,
	envMap: nightEnvironment,
})

/** Dull galvanised steel, light enough to catch the moon. */
const mastMetal = new MeshStandardNodeMaterial({
	color: '#7a7d80',
	roughness: 0.6,
	metalness: 0.3,
	envMap: nightEnvironment,
})

/** Height of the contact wire, and of the wire it hangs from. */
export const contactWireHeight = 2.7
export const messengerWireHeight = 3.4
const mastDistance = -2.4
const mastHeight = 3.8

const mastGeometry = new BoxGeometry(0.16, mastHeight, 0.16)
const armGeometry = new BoxGeometry(0.07, 0.07, -mastDistance + 0.2)
const hangerGeometry = new BoxGeometry(
	0.04,
	messengerWireHeight + 0.15 - contactWireHeight,
	0.04
)

/** A mast on the far side of the track, with an arm out over the wires. */
const createMast = () => {
	const group = new Group()

	const mast = new Mesh(mastGeometry, mastMetal)
	mast.position.set(0, mastHeight / 2 - 0.16, mastDistance)
	const arm = new Mesh(armGeometry, mastMetal)
	arm.position.set(0, messengerWireHeight + 0.15, mastDistance / 2 + 0.1)
	const hanger = new Mesh(hangerGeometry, mastMetal)
	hanger.position.set(
		0,
		(messengerWireHeight + 0.15 + contactWireHeight) / 2,
		0
	)

	for (const mesh of [mast, arm, hanger]) {
		mesh.castShadow = true
		mesh.receiveShadow = true
		group.add(mesh)
	}
	return group
}

/**
 * Adds the gravel bed and a line mast to a track piece, so they're
 * recycled with it. Returns the mast, which is only shown on every other
 * piece.
 */
export const addTrackside = (track: Object3D) => {
	const ballast = new Mesh(ballastGeometry, ballastMaterial)
	ballast.receiveShadow = true
	track.add(ballast)

	const mast = createMast()
	track.add(mast)
	return mast
}

/** One overhead wire along the whole visible stretch of track. */
export const createWire = (radius: number, length: number) => {
	const geometry = new CylinderGeometry(radius, radius, length, 6)
	geometry.rotateZ(Math.PI / 2)
	return new Mesh(geometry, wireMetal)
}
