import type { Material, Object3D } from 'three'

interface Disposable {
	dispose(): void
}

type Item = Disposable | Object3D | undefined

const disposeMaterials = (material: Material | Material[] | undefined) => {
	if (Array.isArray(material)) for (const m of material) m.dispose()
	else material?.dispose()
}

/**
 * Disposes `item`. An Object3D is walked instead: every geometry, material and
 * skeleton under it is disposed, which Threlte doesn't do for objects built in
 * code and passed to `<T is={...}>`.
 */
export const dispose = (item: Item) => {
	if (!item) return

	if ('traverse' in item) {
		item.traverse((object) => {
			const node = object as Object3D & {
				geometry?: Disposable
				material?: Material | Material[]
				skeleton?: Disposable
			}
			node.geometry?.dispose()
			disposeMaterials(node.material)
			node.skeleton?.dispose()
			if ('dispose' in node && typeof node.dispose === 'function') {
				node.dispose()
			}
		})
		return
	}

	item.dispose()
}

/** Disposes everything given (see `dispose`) when the calling component unmounts. */
export const disposeOnUnmount = (...items: Item[]) => {
	$effect(() => () => {
		for (const item of items) dispose(item)
	})
}
