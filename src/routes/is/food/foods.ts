import {
	BatchedMesh,
	Box3,
	BufferAttribute,
	Mesh,
	Vector3,
	type BufferGeometry,
	type Material,
	type MeshStandardMaterial,
	type Object3D,
} from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { brighten } from './cartoon'

/** Thinnest collider half-size, so flat foods (bacon, cheese) don't tunnel. */
const minHalfExtent = 0.05

export interface Food {
	/** Which instance in the batch draws it. */
	instance: number
	/** Half the size of its box-shaped collider. */
	halfExtents: Vector3
	/** Farthest any part of it reaches from its centre. */
	radius: number
}

/** One of the model's meshes, placed where it sits, with its colour baked in. */
const bakeMesh = (mesh: Mesh<BufferGeometry, MeshStandardMaterial>) => {
	const geometry = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld)
	const { x, y, z } = brighten(mesh.material.color)
	const { count } = geometry.getAttribute('position')
	const colors = new Float32Array(count * 3)
	for (let i = 0; i < count; i += 1) colors.set([x, y, z], i * 3)
	return geometry.setAttribute('color', new BufferAttribute(colors, 3))
}

/** Merges a model into one geometry, centred on the origin. */
const bakeModel = (model: Object3D) => {
	const parts: BufferGeometry[] = []
	model.traverse((object) => {
		if (object instanceof Mesh) parts.push(bakeMesh(object))
	})
	const geometry = mergeGeometries(parts)
	for (const part of parts) part.dispose()
	return geometry.center()
}

/**
 * Puts `copies` of every model in `scene` into one batch, so they're all drawn
 * together however many there are. They start hidden.
 */
export const createFoods = (
	scene: Object3D,
	material: Material,
	copies: number
) => {
	scene.updateMatrixWorld(true)
	const geometries = scene.children.map(bakeModel)

	let vertices = 0
	let indices = 0
	for (const { attributes, index } of geometries) {
		vertices += attributes.position.count
		indices += index?.count ?? 0
	}

	const batch = new BatchedMesh(
		geometries.length * copies,
		vertices,
		indices,
		material
	)
	// The food is spread over the whole view: there's no point testing it as one.
	batch.frustumCulled = false

	const foods: Food[] = []
	for (const geometry of geometries) {
		const halfExtents = new Box3()
			.setFromBufferAttribute(
				geometry.getAttribute('position') as BufferAttribute
			)
			.getSize(new Vector3())
			.multiplyScalar(0.5)
			.max(new Vector3().setScalar(minHalfExtent))

		const id = batch.addGeometry(geometry)
		for (let i = 0; i < copies; i += 1) {
			const instance = batch.addInstance(id)
			batch.setVisibleAt(instance, false)
			foods.push({ instance, halfExtents, radius: halfExtents.length() })
		}
		geometry.dispose()
	}

	return { batch, foods }
}
