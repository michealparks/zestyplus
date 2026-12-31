import {
	BufferGeometry,
	Color,
	IndirectStorageBufferAttribute,
	Mesh,
	MeshStandardNodeMaterial,
	Sphere,
	StorageBufferAttribute,
	Vector3,
	type Material,
	type WebGPURenderer,
} from 'three/webgpu'
import {
	Fn,
	If,
	Loop,
	atomicAdd,
	atomicStore,
	dot,
	float,
	instanceIndex,
	int,
	max,
	min,
	mix,
	normalize,
	select,
	sqrt,
	smoothstep,
	storage,
	uint,
	uniform,
	vec3,
	vec4,
} from 'three/tsl'
import { triTable } from 'three/addons/objects/MarchingCubes.js'
import type Node from 'three/src/nodes/core/Node.js'

export type PlaneAxis = 'x' | 'y' | 'z'

/**
 * Where the flat top of a plane-only field lands, in the mesh's local -1..1
 * space along the plane's axis, including the linear interpolation between
 * grid points. Use it to line a real floor up with the plane so the two read
 * as one surface.
 */
export const planeSurfaceLevel = (
	resolution: number,
	strength: number,
	subtract: number,
	isolation = 80
) => {
	const value = (k: number) => {
		const d = k / resolution
		return Math.max(strength / (d * d + 0.0001) - subtract, 0)
	}

	for (let k = 1; k < resolution - 1; k++) {
		const a = value(k)
		const b = value(k + 1)
		if (a >= isolation && b < isolation) {
			const mu = (isolation - a) / (b - a)
			return (k + mu) * (2 / resolution) - 1
		}
	}

	return -1
}

/**
 * Whether GpuMarchingCubes can run: it needs real compute shaders, which the
 * WebGL fallback only partly emulates. Use CpuMarchingCubes where it can't.
 */
export const supportsGpuMarchingCubes = (renderer: WebGPURenderer) =>
	(renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend === true

interface Options {
	/** Grid points per side. Cost grows with resolution³. */
	resolution?: number
	maxBalls?: number
	/** Output budget; extra triangles are dropped. */
	maxTriangles?: number
	/** Field value at which the surface sits (same as three's MarchingCubes). */
	isolation?: number
}

// Cube corners in three's MarchingCubes bit order.
const corners = [
	[0, 0, 0],
	[1, 0, 0],
	[1, 1, 0],
	[0, 1, 0],
	[0, 0, 1],
	[1, 0, 1],
	[1, 1, 1],
	[0, 1, 1],
] as const

// For each of the 12 cube edges: start corner offset (x, y, z) and axis (0 x, 1 y, 2 z).
const edges = new Int32Array([
	0, 0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 1, 1, 0, 1,
	1, 0, 0, 0, 1, 1, 0, 0, 0, 2, 1, 0, 0, 2, 1, 1, 0, 2, 0, 1, 0, 2,
])

/**
 * Metaballs polygonized on the GPU. Produces a real triangle mesh every
 * frame (so it casts and receives shadows) with no CPU work beyond uploading
 * the ball positions:
 *
 * 1. field pass: every grid point sums the ball fields (and an optional plane)
 *    into `vec4(colour, value)`, matching three's MarchingCubes formula.
 * 2. polygonize pass: every cell looks up its triangles, reserves vertex slots
 *    with an atomic counter and writes positions, normals and colours straight
 *    into the mesh's vertex buffers.
 * 3. args pass: copies the vertex count into the indirect draw arguments.
 */
export class GpuMarchingCubes extends Mesh<BufferGeometry, Material> {
	readonly resolution: number
	readonly maxBalls: number
	readonly maxVertices: number

	readonly isolation = uniform(80)
	/**
	 * Softens every ball's field: strength / (d² + softness). Higher values
	 * reach further for the same size, so neighbouring balls stretch toward
	 * each other and merge sooner. 0 is three's classic metaball field.
	 */
	readonly softness = uniform(0)
	/** How far in from the grid's side walls balls fade out, in 0..1 grid units. */
	readonly wallFade = uniform(0.12)
	readonly planeStrength = uniform(0)
	readonly planeSubtract = uniform(12)
	readonly planeAxis = uniform(1, 'int')
	/** Colour of the plane; blends with nearby balls. */
	readonly planeColor = uniform(new Color(0, 0, 0))

	#ballCount = uniform(0, 'int')
	#ballData: Float32Array
	#ballAttribute: StorageBufferAttribute
	#pending = 0

	#computeNodes: Node[]
	#disposables: { dispose(): void }[] = []

	constructor(
		material: Material = new MeshStandardNodeMaterial({ vertexColors: true }),
		{
			resolution = 96,
			maxBalls = 64,
			maxTriangles = 250_000,
			isolation = 80,
		}: Options = {}
	) {
		super(new BufferGeometry(), material)

		const N = resolution
		this.resolution = N
		this.maxBalls = maxBalls
		this.maxVertices = maxTriangles * 3
		this.isolation.value = isolation

		const gridCount = N * N * N

		// --- buffers -----------------------------------------------------------

		// Two vec4 per ball: (x, y, z, strength), (r, g, b, subtract). xyz in 0..1.
		this.#ballData = new Float32Array(maxBalls * 8)
		this.#ballAttribute = new StorageBufferAttribute(this.#ballData, 4)

		const fieldAttribute = new StorageBufferAttribute(
			new Float32Array(gridCount * 4),
			4
		)

		const triTableAttribute = new StorageBufferAttribute(
			Int32Array.from(triTable),
			1
		)
		const triCounts = new Int32Array(256)
		for (let c = 0; c < 256; c++) {
			let n = 0
			while (n < 16 && triTable[c * 16 + n] !== -1) n++
			triCounts[c] = n
		}
		const triCountAttribute = new StorageBufferAttribute(triCounts, 1)
		const edgeAttribute = new StorageBufferAttribute(edges, 4)

		const positionAttribute = new StorageBufferAttribute(
			new Float32Array(this.maxVertices * 4),
			4
		)
		const normalAttribute = new StorageBufferAttribute(
			new Float32Array(this.maxVertices * 4),
			4
		)
		const colorAttribute = new StorageBufferAttribute(
			new Float32Array(this.maxVertices * 4),
			4
		)

		const counterAttribute = new StorageBufferAttribute(new Uint32Array(1), 1)
		// drawIndirect arguments: vertexCount, instanceCount, firstVertex, firstInstance
		const argsAttribute = new IndirectStorageBufferAttribute(
			new Uint32Array([0, 1, 0, 0]),
			4
		)

		this.geometry.setAttribute('position', positionAttribute)
		this.geometry.setAttribute('normal', normalAttribute)
		this.geometry.setAttribute('color', colorAttribute)
		this.geometry.setIndirect(argsAttribute)
		// The mesh lives in -1..1 local space.
		this.geometry.boundingSphere = new Sphere(new Vector3(), Math.sqrt(3))

		this.#disposables.push(
			this.geometry,
			fieldAttribute,
			triTableAttribute,
			triCountAttribute,
			edgeAttribute,
			counterAttribute
		)

		// --- nodes -------------------------------------------------------------

		const balls = storage(this.#ballAttribute, 'vec4').toReadOnly()
		const fieldWrite = storage(fieldAttribute, 'vec4')
		const field = storage(fieldAttribute, 'vec4').toReadOnly()
		const triTableNode = storage(triTableAttribute, 'int').toReadOnly()
		const triCountNode = storage(triCountAttribute, 'int').toReadOnly()
		const edgeNode = storage(edgeAttribute, 'ivec4').toReadOnly()
		const positions = storage(positionAttribute, 'vec4')
		const normals = storage(normalAttribute, 'vec4')
		const colors = storage(colorAttribute, 'vec4')
		const counter = storage(counterAttribute, 'uint').toAtomic()
		const counterRead = storage(counterAttribute, 'uint').toReadOnly()
		const args = storage(argsAttribute, 'uint')

		const gridIndex = (x: Node<'int'>, y: Node<'int'>, z: Node<'int'>) =>
			z
				.mul(N * N)
				.add(y.mul(N))
				.add(x)

		const valueAt = (x: Node<'int'>, y: Node<'int'>, z: Node<'int'>) =>
			field.element(gridIndex(x, y, z)).w

		// Points toward decreasing field, i.e. out of the blobs.
		const gradientAt = (x: Node<'int'>, y: Node<'int'>, z: Node<'int'>) =>
			vec3(
				valueAt(x.sub(1), y, z).sub(valueAt(x.add(1), y, z)),
				valueAt(x, y.sub(1), z).sub(valueAt(x, y.add(1), z)),
				valueAt(x, y, z.sub(1)).sub(valueAt(x, y, z.add(1)))
			)

		const reset = Fn(() => {
			atomicStore(counter.element(0), uint(0))
		})().compute(1)

		const computeField = Fn(() => {
			const index = int(instanceIndex)

			If(index.lessThan(gridCount), () => {
				const x = index.mod(N)
				const y = index.div(N).mod(N)
				const z = index.div(N * N)
				const p = vec3(x, y, z).div(N)

				const value = float(0).toVar()
				const color = vec3(0).toVar()
				const weight = float(0).toVar()

				// Balls fade out toward the grid's side walls (the two axes along
				// the plane), so a ball's pull and colour never reach a wall and
				// get cut off there in a straight line. The plane then always
				// meets the walls flat and plain, the same as the floor beyond.
				const sideA = select(this.planeAxis.equal(0), p.y, p.x)
				const sideB = select(this.planeAxis.equal(2), p.y, p.z)
				const toWall = min(
					min(sideA, float(1).sub(sideA)),
					min(sideB, float(1).sub(sideB))
				)
				const wallFade = smoothstep(0, this.wallFade, toWall)

				// Balls leave a 1-voxel apron at zero so gradients stay in bounds.
				const inner = x
					.greaterThanEqual(1)
					.and(x.lessThanEqual(N - 2))
					.and(y.greaterThanEqual(1))
					.and(y.lessThanEqual(N - 2))
					.and(z.greaterThanEqual(1))
					.and(z.lessThanEqual(N - 2))

				If(inner, () => {
					Loop(
						{
							start: int(0),
							end: this.#ballCount,
							type: 'int',
							condition: '<',
						},
						({ i }) => {
							const a = balls.element(i.mul(2))
							const b = balls.element(i.mul(2).add(1))
							const strength = a.w
							const subtract = b.w

							const d = p.sub(a.xyz)
							const d2 = dot(d, d)
							// Where the field falls to zero.
							const radiusSq = strength.div(subtract).sub(this.softness)

							If(d2.lessThan(radiusSq.sub(0.000001)), () => {
								value.addAssign(
									strength
										.div(d2.add(this.softness).add(0.000001))
										.sub(subtract)
										.mul(wallFade)
								)

								// quintic fade, as in three's MarchingCubes
								const r = sqrt(d2).div(sqrt(radiusSq))
								const fade = float(1).sub(
									r
										.mul(r)
										.mul(r)
										.mul(r.mul(r.mul(6).sub(15)).add(10))
								)
								color.addAssign(b.xyz.mul(fade).mul(wallFade))
								weight.addAssign(fade.mul(wallFade))
							})
						}
					)
				})

				If(this.planeStrength.greaterThan(0), () => {
					const axisCoord = select(
						this.planeAxis.equal(0),
						p.x,
						select(this.planeAxis.equal(1), p.y, p.z)
					)

					const v = this.planeStrength
						.div(axisCoord.mul(axisCoord).add(0.0001))
						.sub(this.planeSubtract)
					value.addAssign(max(v, 0))

					// Colour the plane so it can match the floor. The colour fades in
					// from where the plane's field begins up to its surface, so a
					// ball melting into it shades into the floor colour gradually,
					// with no line where the plane's colour starts.
					const planeWeight = smoothstep(0, this.isolation, v)
					color.addAssign(this.planeColor.mul(planeWeight))
					weight.addAssign(planeWeight)
				})

				fieldWrite.element(index).assign(vec4(color.div(max(weight, 1)), value))
			})
		})().compute(gridCount)

		const maxVertices = this.maxVertices
		const delta = 2 / N

		const polygonize = Fn(() => {
			const index = int(instanceIndex)
			const x = index.mod(N)
			const y = index.div(N).mod(N)
			const z = index.div(N * N)

			// Cells whose corners and gradient neighbours are all inside the grid.
			const valid = index
				.lessThan(gridCount)
				.and(x.greaterThanEqual(1))
				.and(x.lessThanEqual(N - 3))
				.and(y.greaterThanEqual(1))
				.and(y.lessThanEqual(N - 3))
				.and(z.greaterThanEqual(1))
				.and(z.lessThanEqual(N - 3))

			If(valid, () => {
				const cube = int(0).toVar()

				corners.forEach(([ox, oy, oz], bit) => {
					const v = valueAt(x.add(ox), y.add(oy), z.add(oz))
					cube.assign(
						cube.bitOr(
							select(v.lessThan(this.isolation), int(1 << bit), int(0))
						)
					)
				})

				const vertexCount = triCountNode.element(cube)

				If(vertexCount.greaterThan(0), () => {
					const base = int(
						atomicAdd(counter.element(0), uint(vertexCount))
					).toVar()

					Loop(
						{ start: int(0), end: vertexCount, type: 'int', condition: '<' },
						({ i }) => {
							const vertex = base.add(i)

							If(vertex.lessThan(maxVertices), () => {
								const edge = edgeNode.element(
									triTableNode.element(cube.mul(16).add(i))
								)
								const axis = edge.w

								const ax = x.add(edge.x)
								const ay = y.add(edge.y)
								const az = z.add(edge.z)
								const bx = ax.add(select(axis.equal(0), int(1), int(0)))
								const by = ay.add(select(axis.equal(1), int(1), int(0)))
								const bz = az.add(select(axis.equal(2), int(1), int(0)))

								const fa = field.element(gridIndex(ax, ay, az))
								const fb = field.element(gridIndex(bx, by, bz))
								const mu = this.isolation.sub(fa.w).div(fb.w.sub(fa.w))

								const grid = mix(vec3(ax, ay, az), vec3(bx, by, bz), mu)
								const normal = normalize(
									mix(gradientAt(ax, ay, az), gradientAt(bx, by, bz), mu)
								)

								positions
									.element(vertex)
									.assign(vec4(grid.mul(delta).sub(1), 1))
								normals.element(vertex).assign(vec4(normal, 0))
								colors.element(vertex).assign(vec4(mix(fa.xyz, fb.xyz, mu), 1))
							})
						}
					)
				})
			})
		})().compute(gridCount)

		const writeArgs = Fn(() => {
			const count = counterRead.element(0)
			args
				.element(0)
				.assign(select(count.lessThan(maxVertices), count, uint(maxVertices)))
			args.element(1).assign(uint(1))
		})().compute(1)

		this.#computeNodes = [reset, computeField, polygonize, writeArgs]

		this.#disposables.push(
			this.#ballAttribute as unknown as { dispose(): void },
			...(this.#computeNodes as unknown as { dispose(): void }[])
		)

		this.frustumCulled = false
	}

	setShape(isolation: number, softness: number) {
		this.isolation.value = isolation
		this.softness.value = softness
	}

	/** Start a new frame of balls. */
	reset() {
		this.#pending = 0
	}

	/**
	 * Add a ball. Position is in the mesh's 0..1 grid space; strength and
	 * subtract behave like three's MarchingCubes.addBall.
	 */
	addBall(
		x: number,
		y: number,
		z: number,
		strength: number,
		subtract: number,
		color: Color
	) {
		if (this.#pending >= this.maxBalls) return

		const o = this.#pending * 8
		const data = this.#ballData
		data[o] = x
		data[o + 1] = y
		data[o + 2] = z
		data[o + 3] = strength
		data[o + 4] = color.r
		data[o + 5] = color.g
		data[o + 6] = color.b
		data[o + 7] = subtract
		this.#pending++
	}

	/** Set the single optional plane; strength 0 disables it. */
	setPlane(axis: PlaneAxis, strength: number, subtract: number, color?: Color) {
		this.planeAxis.value = axis === 'x' ? 0 : axis === 'y' ? 1 : 2
		this.planeStrength.value = strength
		this.planeSubtract.value = subtract
		if (color) this.planeColor.value.copy(color)
		else this.planeColor.value.setRGB(0, 0, 0)
	}

	/** Upload the balls and rebuild the mesh on the GPU. */
	update(renderer: WebGPURenderer) {
		this.#ballCount.value = this.#pending
		this.#ballAttribute.needsUpdate = true
		renderer.compute(this.#computeNodes as never)
	}

	dispose() {
		for (const d of this.#disposables) d.dispose()
	}
}
