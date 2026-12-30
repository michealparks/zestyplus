import { Matrix4, Vector3, type InstancedMesh } from 'three/webgpu'

export interface Surface {
	/** Height of the topmost surface at a point. */
	heightAt: (x: number, z: number) => number
	/** Writes the upward normal at a point, and returns it. */
	normalAt: (x: number, z: number, target: Vector3) => Vector3
}

const cell = 0.4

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

	const heightAt = (x: number, z: number) => {
		const column = Math.round((x - minX) / cell)
		const row = Math.round((z - minZ) / cell)
		return column < 0 || row < 0 || column >= columns || row >= rows
			? floorY
			: heights[row * columns + column]
	}

	const normalAt = (x: number, z: number, target: Vector3) =>
		target
			.set(
				heightAt(x - cell, z) - heightAt(x + cell, z),
				cell * 2,
				heightAt(x, z - cell) - heightAt(x, z + cell)
			)
			.normalize()

	return { heightAt, normalAt }
}
