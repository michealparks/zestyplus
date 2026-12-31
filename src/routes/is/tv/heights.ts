import { Matrix4, Vector3, type InstancedMesh } from 'three/webgpu'

export interface Surface {
	floorY: number
	/** Height of the topmost surface at a point. */
	heightAt: (x: number, z: number) => number
	/** Writes the upward normal at a point, ignoring sheer drops nearby. */
	normalAt: (x: number, z: number, target: Vector3) => Vector3
	/**
	 * Writes the level direction from a point at height `y` inside something
	 * to the nearest open air, or zero if there's none close by.
	 */
	wallAt: (x: number, z: number, y: number, target: Vector3) => Vector3
}

const cell = 0.4
/** Neighbouring cells further apart than this are a drop, not a slope. */
const sheer = 0.6

/** Maps the tops of every instance of a mesh, as seen from above. */
export const createSurface = (mesh: InstancedMesh, floorY: number): Surface => {
	mesh.computeBoundingBox()
	const bounds = mesh.boundingBox
	const minX = (bounds?.min.x ?? 0) - cell
	const minZ = (bounds?.min.z ?? 0) - cell
	const columns = Math.ceil(((bounds?.max.x ?? 0) - minX) / cell) + 2
	const rows = Math.ceil(((bounds?.max.z ?? 0) - minZ) / cell) + 2
	const heights = new Float32Array(columns * rows).fill(floorY)

	const position = mesh.geometry.getAttribute('position')
	const index = mesh.geometry.getIndex()
	const matrix = new Matrix4()
	const [a, b, c] = [new Vector3(), new Vector3(), new Vector3()]
	const corners = [a, b, c]
	const count = index?.count ?? position.count

	for (let i = 0; i < mesh.count; i += 1) {
		mesh.getMatrixAt(i, matrix)

		for (let t = 0; t < count; t += 3) {
			corners.forEach((corner, k) => {
				const vertex = index ? index.getX(t + k) : t + k
				corner.fromBufferAttribute(position, vertex).applyMatrix4(matrix)
			})

			// Walk the cells under the triangle, keeping the highest point
			const area = (b.z - c.z) * (a.x - c.x) + (c.x - b.x) * (a.z - c.z)
			if (Math.abs(area) < 1e-6) continue

			const x0 = Math.ceil((Math.min(a.x, b.x, c.x) - minX) / cell)
			const x1 = Math.floor((Math.max(a.x, b.x, c.x) - minX) / cell)
			const z0 = Math.ceil((Math.min(a.z, b.z, c.z) - minZ) / cell)
			const z1 = Math.floor((Math.max(a.z, b.z, c.z) - minZ) / cell)

			for (let row = z0; row <= z1; row += 1) {
				for (let column = x0; column <= x1; column += 1) {
					const x = minX + column * cell - c.x
					const z = minZ + row * cell - c.z
					const u = ((b.z - c.z) * x + (c.x - b.x) * z) / area
					const v = ((c.z - a.z) * x + (a.x - c.x) * z) / area
					if (u < 0 || v < 0 || u + v > 1) continue

					const at = row * columns + column
					const y = u * a.y + v * b.y + (1 - u - v) * c.y
					if (y > heights[at]) heights[at] = y
				}
			}
		}
	}

	const cellAt = (column: number, row: number) =>
		column < 0 || row < 0 || column >= columns || row >= rows
			? floorY
			: heights[row * columns + column]

	const heightAt = (x: number, z: number) => {
		const u = (x - minX) / cell
		const v = (z - minZ) / cell
		const column = Math.floor(u)
		const row = Math.floor(v)
		const p = cellAt(column, row)
		const q = cellAt(column + 1, row)
		const r = cellAt(column, row + 1)
		const s = cellAt(column + 1, row + 1)

		// Blend along slopes, but keep edges sharp
		if (Math.max(p, q, r, s) - Math.min(p, q, r, s) > sheer * 2) {
			return cellAt(Math.round(u), Math.round(v))
		}
		const fu = u - column
		const fv = v - row
		return (p * (1 - fu) + q * fu) * (1 - fv) + (r * (1 - fu) + s * fu) * fv
	}

	/** Slope between two points a cell either side, from whichever are level. */
	const slope = (before: number, here: number, after: number) => {
		const a = here - before
		const b = after - here
		const useA = Math.abs(a) < sheer
		const useB = Math.abs(b) < sheer
		return ((useA ? a : 0) + (useB ? b : 0)) / (cell * (+useA + +useB || 1))
	}

	const normalAt = (x: number, z: number, target: Vector3) => {
		const here = heightAt(x, z)
		return target
			.set(
				-slope(heightAt(x - cell, z), here, heightAt(x + cell, z)),
				1,
				-slope(heightAt(x, z - cell), here, heightAt(x, z + cell))
			)
			.normalize()
	}

	const wallAt = (x: number, z: number, y: number, target: Vector3) => {
		for (let reach = cell; reach < 3; reach += cell) {
			target.set(0, 0, 0)
			for (let i = 0; i < 8; i += 1) {
				const angle = (i / 8) * Math.PI * 2
				const dx = Math.cos(angle)
				const dz = Math.sin(angle)
				if (heightAt(x + dx * reach, z + dz * reach) <= y) {
					target.x += dx
					target.z += dz
				}
			}
			if (target.lengthSq() > 0.01) return target.normalize()
		}
		return target.set(0, 0, 0)
	}

	return { floorY, heightAt, normalAt, wallAt }
}
