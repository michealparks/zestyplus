<script module>
	// create a smooth curve from 4 points
	const curve = new CatmullRomCurve3([
		new Vector3(-3, 0, 0),
		new Vector3(-1, 1, -1),
		new Vector3(1, -1, 1),
		new Vector3(3, 0, 0),
	])

	// convert curve to an array of 100 points
	const points = curve.getPoints(100)
	const orange = new Color('#fe3d00')
	const purple = new Color('#9800fe')
</script>

<script lang="ts">
	import type { Props as ThrelteProps } from '@threlte/core/webgpu'
	import { Vector3, CatmullRomCurve3, Color, type Mesh } from 'three'
	import { T, useTask } from '@threlte/core/webgpu'
	import { MeshLineMaterial, MeshLineGeometry } from '@threlte/extras/webgpu'

	interface Props extends ThrelteProps<Mesh> {
		baseWidth?: number
		baseDashOffset?: number
		dashOffset?: number
		opacity?: number
		dashRatio?: number
	}

	let {
		baseWidth = 0.3,
		baseDashOffset = 0,
		opacity = 1,
		dashRatio = 0.8,
		dashOffset,
		...rest
	}: Props = $props()

	let offset = $derived(dashOffset ?? baseDashOffset)

	let animatedOffset = $state(0)
	let color = $state('#ffffff')
	const tmpColor = new Color()

	const width = $derived(Math.max(Math.sin(offset * 2) / 5 + baseWidth, 0.01))

	useTask((delta) => {
		// increase the dash offset
		if (!dashOffset) {
			animatedOffset += delta / 2
		}

		// transition between two colors
		color = `#${tmpColor.lerpColors(orange, purple, Math.sin(delta * 8) + 0.5).getHexString()}`
	})
</script>

<T.Mesh
	position.y={3}
	scale={2}
	{...rest}
>
	<MeshLineGeometry {points} />
	<MeshLineMaterial
		{width}
		{color}
		dashArray={1.1}
		{dashRatio}
		dashOffset={dashOffset ?? baseDashOffset + animatedOffset}
		transparent
		{opacity}
		depthTest={false}
	/>
</T.Mesh>
