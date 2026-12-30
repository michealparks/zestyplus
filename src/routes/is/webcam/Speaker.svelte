<script lang="ts">
	import type { ComponentProps } from 'svelte'
	import type { Props } from '@threlte/core/webgpu'
	import type { Group } from 'three/webgpu'
	import { MathUtils } from 'three/webgpu'
	import { T, useTask } from '@threlte/core/webgpu'
	import { useAnalyser } from '#lib'
	import { Edges } from '@threlte/extras/webgpu'
	import { quartIn, quartOut } from 'svelte/easing'
	import { Tween } from 'svelte/motion'
	import SoundArcs from './SoundArcs.svelte'
	import { theme } from './theme'

	export type SpeakerProps = Props<Group> & {
		arcs: ComponentProps<typeof SoundArcs>
	}

	let { arcs, ...rest }: SpeakerProps = $props()

	const analyser = useAnalyser()

	let jumpOffsetY = new Tween(0)
	let jumpRotationX = new Tween(0)
	let jumpRotationZ = new Tween(0)
	/** The drum's hit envelope, which the cone pumps with. */
	let pump = $state(0)

	const randomSign = () => Math.round(Math.random()) * 2 - 1

	/** Shortest time between jumps, so a flam doesn't double up. */
	const minGap = 0.12
	let sinceJump = Infinity
	/** Bumped on each jump, so a restarted jump cancels the old landing. */
	let jumpId = 0

	/** Jump, `strength` (0..1) high. A new hit mid-jump starts over. */
	const jump = (strength: number) => {
		const id = ++jumpId
		const upDuration = 70 + Math.random() * 50
		const height = 0.12 + 0.16 * strength
		const tilt = 2 + 3 * strength

		jumpOffsetY.set(height, {
			duration: upDuration,
			easing: quartOut,
		})
		jumpRotationX.set(Math.random() * tilt * randomSign(), {
			duration: upDuration,
			easing: quartOut,
		})
		jumpRotationZ.set(Math.random() * tilt * randomSign(), {
			duration: upDuration,
			easing: quartOut,
		})

		setTimeout(() => {
			if (id !== jumpId) return
			const downDuration = 120 + Math.random() * 70

			jumpOffsetY.set(0, {
				duration: downDuration,
				easing: quartIn,
			})
			jumpRotationX.set(0, {
				duration: downDuration,
				easing: quartIn,
			})
			jumpRotationZ.set(0, {
				duration: downDuration,
				easing: quartIn,
			})
		}, upDuration)
	}

	useTask((delta) => {
		sinceJump += delta
		const { drum } = arcs

		// Jump on this speaker's drum, the same hits that send out its arcs.
		const hit = drum === 'kick' ? analyser.kickOnset : analyser.snareOnset
		if (hit && sinceJump >= minGap) {
			sinceJump = 0
			// The envelope jumps to about 0.6..1 on a hit, by how hard it was.
			jump(Math.min(1, Math.max(0, (analyser[drum] - 0.6) / 0.4)))
		}

		pump = analyser[drum]
	})
</script>

<T.Group {...rest}>
	<!-- Level with the cone -->
	<T.Group position.y={1.76}>
		<SoundArcs {...arcs} />
	</T.Group>

	<T.Group
		position.y={jumpOffsetY.current}
		rotation.z={MathUtils.DEG2RAD * jumpRotationZ.current}
		rotation.x={MathUtils.DEG2RAD * jumpRotationX.current}
	>
		<!-- CASE -->
		<T.Mesh
			castShadow
			receiveShadow
			position.y={1.26}
			scale={0.5}
		>
			<T.BoxGeometry args={[3, 5, 3]} />
			<T.MeshStandardMaterial color={theme.speaker} />
			<Edges
				color={theme.outline}
				scale={1.001}
			/>

			<!-- CONE -->
			<T.Mesh
				position.z={1.1}
				position.y={1}
				scale={1 + pump * 0.35}
				rotation.x={MathUtils.DEG2RAD * -90}
			>
				<T.ConeGeometry args={[1, 1, 64]} />
				<T.MeshStandardMaterial
					flatShading
					color={theme.cone}
				/>
				<Edges
					color={theme.outline}
					scale={1.001}
					thresholdAngle={20}
				/>
			</T.Mesh>
		</T.Mesh>
	</T.Group>
</T.Group>
