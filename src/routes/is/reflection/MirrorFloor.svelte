<script lang="ts">
	import { onDestroy } from 'svelte'
	import { T } from '@threlte/core/webgpu'
	import {
		cameraPosition,
		cos,
		dot,
		exp,
		float,
		Fn,
		normalize,
		positionWorld,
		reflect,
		reflector,
		sample,
		smoothstep,
		vec2,
		vec3,
		vec4,
	} from 'three/tsl'
	import { hashBlur } from 'three/addons/tsl/display/hashBlur.js'
	import { MeshBasicNodeMaterial, type Node } from 'three/webgpu'
	import { createStudio, type Uniforms } from './chrome'

	interface Props {
		uniforms: Uniforms
	}

	let { uniforms }: Props = $props()

	const reflection = reflector({ resolutionScale: 0.75, bounces: false })
	reflection.target.rotateX(-Math.PI / 2)

	const createMaterial = (u: Uniforms) => {
		const studio = createStudio(u)
		const material = new MeshBasicNodeMaterial()
		material.transparent = true

		material.colorNode = Fn(() => {
			const p = positionWorld.xz
			const distance = p.length().max(0.001)
			const outward = p.div(distance)

			// Rings spreading from under the blob, one per shockwave
			const slope = float(0).toVar()
			u.shocks.forEach((shock, i) => {
				const age = u.shockAges[i]
				const front = distance.sub(age.mul(4.5))
				slope.addAssign(
					cos(front.mul(8))
						.mul(exp(front.mul(front).mul(-3)))
						.mul(exp(age.mul(-1.4)))
						.mul(shock.w)
				)
			})

			const offset = vec2(outward.x, outward.y).mul(slope).mul(0.12)
			const mirrored = hashBlur(
				sample(
					(uv) => reflection.sample(uv.add(offset)),
					reflection.uvNode as Node<'vec2'>
				),
				float(0.006)
			)

			const normal = normalize(
				vec3(outward.x.mul(slope), 1, outward.y.mul(slope))
			)
			const view = normalize(positionWorld.sub(cameraPosition))
			const fresnel = float(1)
				.sub(dot(normal, view).negate().clamp(0, 1))
				.pow(3)

			// Ripples catch the studio lights directly
			const sheen = studio(reflect(view, normal)).mul(
				slope.abs().mul(5).clamp(0, 0.7)
			)

			const color = mirrored.rgb.mul(fresnel.mul(0.4).add(0.55)).add(sheen)
			return vec4(color, smoothstep(14, 4, distance))
		})()

		return material
	}

	// The uniforms object is created once per scene and never swapped.
	// svelte-ignore state_referenced_locally
	const material = createMaterial(uniforms)

	onDestroy(() => reflection.dispose())
</script>

<T is={reflection.target} />

<T.Mesh rotation.x={-Math.PI / 2}>
	<T.CircleGeometry args={[14, 64]} />
	<T is={material} />
</T.Mesh>
