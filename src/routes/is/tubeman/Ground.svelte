<script lang="ts">
	import { T } from '@threlte/core/webgpu'
	import { float, positionWorld, smoothstep, vec2 } from 'three/tsl'
	import { MeshStandardNodeMaterial } from 'three/webgpu'

	interface Props {
		/** Where the ground is brightest, as x, z. */
		center?: [number, number]
		/** Fully there within this distance of the center. */
		inner?: number
		/** Faded out completely by this distance, before the plane's edge. */
		outer?: number
		/** Height of the ground. */
		y?: number
		color?: string
	}

	const {
		center = [0, -9],
		inner = 6,
		outer = 22,
		y = -0.5,
		color = '#0a0a0a',
	}: Props = $props()

	// A dark floor that's barely there: it fades to nothing with distance, so
	// it never shows an edge against the black, and mostly gives the shadows
	// something to fall on.
	const material = new MeshStandardNodeMaterial({
		transparent: true,
		depthWrite: false,
		roughness: 1,
	})
	$effect(() => {
		material.color.set(color)
		const distance = positionWorld.xz.distance(vec2(center[0], center[1]))
		material.opacityNode = float(1).sub(
			smoothstep(float(inner), float(outer), distance)
		)
		material.needsUpdate = true
	})
</script>

<T.Mesh
	rotation.x={-Math.PI / 2}
	position.y={y}
	receiveShadow
>
	<T.PlaneGeometry args={[outer * 2.5, outer * 2.5]} />
	<T is={material} />
</T.Mesh>
