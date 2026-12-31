import { Color, MeshStandardNodeMaterial, type Material } from 'three/webgpu'
import { MarchingCubes } from 'three/addons/objects/MarchingCubes.js'
import type { PlaneAxis } from './GpuMarchingCubes'

interface Options {
	/** Grid points per side. Cost grows with resolution³. */
	resolution?: number
	/** Output budget; extra triangles are dropped. */
	maxTriangles?: number
}

const smoothstep = (low: number, high: number, x: number) => {
	const t = Math.min(Math.max((x - low) / (high - low), 0), 1)
	return t * t * (3 - 2 * t)
}

/**
 * Stands in for GpuMarchingCubes on the WebGL fallback, which has none of the
 * compute features that needs (atomics, writes to any vertex, indirect draws).
 * It fills the same field on the CPU, and three polygonizes it. Keep the
 * formulas in step with GpuMarchingCubes, and the resolution low.
 */
export class CpuMarchingCubes extends MarchingCubes {
	#softness = 0
	/** How far in from the grid's side walls balls fade out, in 0..1 grid units. */
	readonly #wallFade = 0.12
	#planeAxis = 1
	#planeStrength = 0
	#planeSubtract = 12
	readonly #planeColor = new Color(0, 0, 0)

	/** x, y, z, strength, r, g, b, subtract for each ball. */
	#balls: number[] = []
	readonly #colors: Float32Array
	/** Total colour weight at each grid point. */
	readonly #weights: Float32Array

	constructor(
		material: Material = new MeshStandardNodeMaterial({ vertexColors: true }),
		{ resolution = 48, maxTriangles = 30_000 }: Options = {}
	) {
		super(resolution, material, false, true, maxTriangles)
		this.#colors = this.palette as Float32Array
		this.#weights = new Float32Array(resolution ** 3)
		this.frustumCulled = false
	}

	setShape(isolation: number, softness: number) {
		this.isolation = isolation
		this.#softness = softness
	}

	/** Start a new frame of balls. */
	override reset() {
		// Three's constructor calls this before the fields here exist.
		if (#balls in this) this.#balls.length = 0
	}

	override addBall(
		x: number,
		y: number,
		z: number,
		strength: number,
		subtract: number,
		color: Color
	) {
		this.#balls.push(x, y, z, strength, color.r, color.g, color.b, subtract)
	}

	/** Set the single optional plane; strength 0 disables it. */
	setPlane(axis: PlaneAxis, strength: number, subtract: number, color?: Color) {
		this.#planeAxis = axis === 'x' ? 0 : axis === 'y' ? 1 : 2
		this.#planeStrength = strength
		this.#planeSubtract = subtract
		if (color) this.#planeColor.copy(color)
		else this.#planeColor.setRGB(0, 0, 0)
	}

	/** Fill the field and rebuild the mesh. */
	override update() {
		this.field.fill(0)
		this.#colors.fill(0)
		this.#weights.fill(0)

		for (let o = 0; o < this.#balls.length; o += 8) this.#fillBall(o)
		if (this.#planeStrength > 0) this.#fillPlane()

		for (let q = 0; q < this.#weights.length; q += 1) {
			const weight = this.#weights[q]
			if (weight <= 1) continue
			this.#colors[q * 3] /= weight
			this.#colors[q * 3 + 1] /= weight
			this.#colors[q * 3 + 2] /= weight
		}

		super.update()
	}

	#fillBall(o: number) {
		const [bx, by, bz, strength, r, g, b, subtract] = this.#balls.slice(
			o,
			o + 8
		)
		const N = this.size
		const softness = this.#softness
		// Where the field falls to zero.
		const radiusSq = strength / subtract - softness
		if (radiusSq <= 0) return
		const radius = Math.sqrt(radiusSq)

		// Balls leave a 1-voxel apron at zero so gradients stay in bounds.
		const from = (center: number) =>
			Math.max(1, Math.ceil((center - radius) * N))
		const to = (center: number) =>
			Math.min(N - 2, Math.floor((center + radius) * N))
		const [x0, x1, y0, y1] = [from(bx), to(bx), from(by), to(by)]
		const [z0, z1] = [from(bz), to(bz)]

		for (let z = z0; z <= z1; z += 1) {
			const pz = z / N
			const dz2 = (pz - bz) ** 2
			for (let y = y0; y <= y1; y += 1) {
				const py = y / N
				const dyz2 = dz2 + (py - by) ** 2
				if (dyz2 >= radiusSq) continue
				for (let x = x0; x <= x1; x += 1) {
					const px = x / N
					const d2 = dyz2 + (px - bx) ** 2
					if (d2 >= radiusSq - 0.000001) continue

					// Fade out toward the side walls, so nothing gets cut off there.
					const sideA = this.#planeAxis === 0 ? py : px
					const sideB = this.#planeAxis === 2 ? py : pz
					const toWall = Math.min(sideA, 1 - sideA, sideB, 1 - sideB)
					const wallFade = smoothstep(0, this.#wallFade, toWall)

					const q = z * N * N + y * N + x
					this.field[q] +=
						(strength / (d2 + softness + 0.000001) - subtract) * wallFade

					// quintic fade, as in three's MarchingCubes
					const t = Math.sqrt(d2) / radius
					const weight = (1 - t * t * t * (t * (t * 6 - 15) + 10)) * wallFade
					this.#colors[q * 3] += r * weight
					this.#colors[q * 3 + 1] += g * weight
					this.#colors[q * 3 + 2] += b * weight
					this.#weights[q] += weight
				}
			}
		}
	}

	#fillPlane() {
		const N = this.size
		const strides = [1, N, N * N]
		const up = strides[this.#planeAxis]
		const [sideA, sideB] = strides.filter((_, axis) => axis !== this.#planeAxis)
		const { r, g, b } = this.#planeColor

		for (let k = 0; k < N; k += 1) {
			const value =
				this.#planeStrength / ((k / N) ** 2 + 0.0001) - this.#planeSubtract
			if (value <= 0) break

			const weight = smoothstep(0, this.isolation, value)
			for (let i = 0; i < N; i += 1) {
				for (let j = 0; j < N; j += 1) {
					const q = k * up + i * sideA + j * sideB
					this.field[q] += value
					this.#colors[q * 3] += r * weight
					this.#colors[q * 3 + 1] += g * weight
					this.#colors[q * 3 + 2] += b * weight
					this.#weights[q] += weight
				}
			}
		}
	}

	dispose() {
		this.geometry.dispose()
	}
}
