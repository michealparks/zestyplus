<script lang="ts">
	import { untrack } from 'svelte'
	import { T, useTask } from '@threlte/core/webgpu'
	import { OrbitControls } from '@threlte/extras/webgpu'
	import { CatmullRomCurve3, Vector3, type PerspectiveCamera } from 'three'
	import type { OrbitControls as OrbitControlsImpl } from 'three/addons/controls/OrbitControls.js'

	interface Props {
		/** Where the camera rests, as x, y, z. */
		position: [number, number, number]
		/** What it looks at while resting. */
		target: [number, number, number]
		/**
		 * Points the occasional tour passes through, in order. The tour starts
		 * and ends wherever the camera is when it begins.
		 */
		tour: [number, number, number][]
		/** Seconds of rest between tours, as a random range. */
		tourGap?: [number, number]
		/** How long a tour takes, in seconds. */
		tourSeconds?: number
		/** Height the camera looks at during a tour: about face level. */
		lookHeight?: number
		/** Where each tube man stands, as x, z: the tour looks at their faces. */
		crowd: [number, number][]
		/**
		 * The middle of the crowd, looked at when no tube man is ahead, so the
		 * camera never looks out of the lot.
		 */
		crowdCenter: [number, number, number]
		/** Seconds before the first tour. Random, like the rest, if left out. */
		firstTourIn?: number
	}

	const props: Props = $props()
	const {
		tour,
		tourGap = [38, 52],
		tourSeconds = 30,
		lookHeight = 4.2,
		crowd,
		crowdCenter,
		firstTourIn,
	} = untrack(() => ({ ...props }))
	const center = new Vector3(...crowdCenter)

	let camera = $state<PerspectiveCamera>()
	let controls = $state<OrbitControlsImpl>()

	const randomGap = () => tourGap[0] + Math.random() * (tourGap[1] - tourGap[0])

	// Drift: the camera wanders slowly, like it's handheld on a slow walk.
	// Each axis is a couple of slow waves with unrelated periods (20 to 75
	// seconds), so the path never visibly repeats. It's added as a change each
	// frame, so orbiting by hand still works and the drift carries on from
	// wherever you leave it.
	const drift = new Vector3()
	const lastDrift = new Vector3()
	const lookDrift = new Vector3()
	const lastLookDrift = new Vector3()
	let driftTime = 0
	let started = false

	// Tour: every so often the camera leaves its spot, weaves through the
	// crowd at face level, and comes back.
	let tourIn = firstTourIn ?? randomGap()
	let tourAt = -1
	let curve: CatmullRomCurve3 | undefined
	const home = new Vector3()
	const homeTarget = new Vector3()
	const ahead = new Vector3()
	const look = new Vector3()
	const travel = new Vector3()
	let homeDistance = 1

	/**
	 * How far along the path the camera is, 0..1, at a fraction of the tour's
	 * time. It speeds up and slows down over the first and last stretch along
	 * a cosine, so even its acceleration changes smoothly, and moves steadily
	 * between.
	 */
	const ramp = 0.15
	const progress = (t: number): number => {
		const v = 1 / (1 - ramp)
		if (t < ramp)
			return (
				v * (t / 2 - (ramp / (2 * Math.PI)) * Math.sin((Math.PI * t) / ramp))
			)
		if (t > 1 - ramp) return 1 - progress(1 - t)
		return v * (t - ramp / 2)
	}

	/**
	 * The way the camera faces through the tour, worked out when it starts:
	 * heading and tilt in radians at evenly spaced moments.
	 */
	const lookSamples = 600
	const headings = new Float32Array(lookSamples + 1)
	const tilts = new Float32Array(lookSamples + 1)
	/** Seconds of tour the look directions are averaged over. */
	const lookSmoothing = 3

	const smoothstep = (a: number, b: number, x: number) => {
		const t = Math.min(Math.max((x - a) / (b - a), 0), 1)
		return t * t * (3 - 2 * t)
	}

	/**
	 * Writes into `out` the face of the best tube man to look at from `from`,
	 * or the middle of the crowd if there's nobody. He has to be:
	 * - not behind the camera, given the way it's moving;
	 * - 4 to 12 away: anyone nearer is passing by, and aiming at them would
	 *   fill the view with one tube, or with empty air if they're down;
	 * - on the crowd's side, when the camera is out at the edge, so the rest
	 *   of the crowd fills the background rather than the empty dark.
	 * Nearer and straighter ahead is better.
	 */
	const pickFace = (from: Vector3, heading: Vector3, out: Vector3) => {
		const hx = heading.x
		const hz = heading.z
		const hl = Math.hypot(hx, hz) || 1
		let best = Infinity
		out.copy(center)
		for (const [x, z] of crowd) {
			const dx = x - from.x
			const dz = z - from.z
			const distance = Math.hypot(dx, dz)
			if (distance < 4 || distance > 12) continue
			const ahead = (dx * hx + dz * hz) / (distance * hl)
			if (ahead < 0) continue
			const cx = center.x - from.x
			const cz = center.z - from.z
			const toCenter = Math.hypot(cx, cz)
			if (toCenter > 3 && (dx * cx + dz * cz) / (distance * toCenter) < 0.5) {
				continue
			}
			// Prefer near and straight ahead.
			const score = distance * (2 - ahead)
			if (score < best) {
				best = score
				out.set(x, lookHeight, z)
			}
		}
	}

	const startTour = (from: Vector3, target: Vector3) => {
		home.copy(from)
		homeTarget.copy(target)
		homeDistance = home.distanceTo(homeTarget)
		curve = new CatmullRomCurve3(
			[home, ...tour.map((p) => new Vector3(...p)), home],
			false,
			'centripetal'
		)
		planLook(curve)
		tourAt = 0
	}

	/**
	 * Plans where the camera faces for the whole tour, so it can turn
	 * smoothly. At each moment it wants the face of the best tube man in
	 * view (see `pickFace`), easing from and back to the resting view at
	 * either end. Those wants jump from one man to the next, so they're
	 * averaged over a few seconds: the camera then turns continuously,
	 * speeding up and slowing down gently, and never snaps.
	 */
	const planLook = (path: CatmullRomCurve3) => {
		const rawHeadings = new Float32Array(lookSamples + 1)
		const rawTilts = new Float32Array(lookSamples + 1)
		for (let i = 0; i <= lookSamples; i += 1) {
			const s = progress(i / lookSamples)
			path.getPointAt(s, travel)
			const from = travel.clone()
			pickFace(from, path.getTangentAt(s, travel), ahead)
			const away = smoothstep(0, 0.1, s) * (1 - smoothstep(0.7, 0.92, s))
			look.lerpVectors(homeTarget, ahead, away).sub(from).normalize()

			// Heading is unwrapped against the last one, so it never jumps a
			// full turn and the averaging below can't take the long way round.
			let heading = Math.atan2(look.x, -look.z)
			if (i > 0) {
				const last = rawHeadings[i - 1]
				while (heading - last > Math.PI) heading -= Math.PI * 2
				while (heading - last < -Math.PI) heading += Math.PI * 2
			}
			rawHeadings[i] = heading
			rawTilts[i] = Math.asin(Math.min(Math.max(look.y, -1), 1))
		}

		// Average over a bell curve a few seconds wide. Past either end, the end
		// value repeats.
		const sigma = (lookSmoothing / tourSeconds) * lookSamples
		const reach = Math.ceil(sigma * 3)
		for (let i = 0; i <= lookSamples; i += 1) {
			let heading = 0
			let tilt = 0
			let total = 0
			for (let k = -reach; k <= reach; k += 1) {
				const j = Math.min(Math.max(i + k, 0), lookSamples)
				const weight = Math.exp(-(k * k) / (2 * sigma * sigma))
				heading += rawHeadings[j] * weight
				tilt += rawTilts[j] * weight
				total += weight
			}
			heading /= total
			tilt /= total

			// Settle exactly onto the resting view at the very start and end.
			const t = i / lookSamples
			const exact = Math.max(1 - smoothstep(0, 0.06, t), smoothstep(0.94, 1, t))
			headings[i] = heading + (rawHeadings[i] - heading) * exact
			tilts[i] = tilt + (rawTilts[i] - tilt) * exact
		}
	}

	useTask((delta) => {
		if (camera === undefined || controls === undefined) return
		const dt = Math.min(delta, 0.1)

		if (tourAt >= 0 && curve !== undefined) {
			tourAt += dt / tourSeconds
			if (tourAt >= 1) {
				// Back home: hand the camera back to the drift and the controls.
				camera.position.copy(home)
				controls.target.copy(homeTarget)
				controls.enabled = true
				tourAt = -1
				tourIn = randomGap()
			} else {
				const s = progress(tourAt)
				curve.getPointAt(s, camera.position)

				// Face the planned way, blended between the two nearest samples.
				const at = tourAt * lookSamples
				const i = Math.min(Math.floor(at), lookSamples - 1)
				const f = at - i
				const heading = headings[i] + (headings[i + 1] - headings[i]) * f
				const tilt = tilts[i] + (tilts[i + 1] - tilts[i]) * f
				look.set(
					Math.sin(heading) * Math.cos(tilt),
					Math.sin(tilt),
					-Math.cos(heading) * Math.cos(tilt)
				)
				controls.target
					.copy(camera.position)
					.addScaledVector(look, homeDistance)
			}
			controls.update()
			return
		}

		tourIn -= dt
		if (tourIn <= 0) {
			controls.enabled = false
			startTour(camera.position, controls.target)
			return
		}

		driftTime += dt
		drift.set(
			Math.sin(driftTime * 0.21) * 0.9 + Math.sin(driftTime * 0.083 + 1) * 0.6,
			Math.sin(driftTime * 0.17 + 2) * 0.3 +
				Math.sin(driftTime * 0.31 + 5) * 0.1,
			Math.sin(driftTime * 0.13 + 4) * 0.8
		)
		lookDrift.set(
			Math.sin(driftTime * 0.11 + 3) * 0.5,
			Math.sin(driftTime * 0.19 + 1) * 0.25,
			0
		)

		// Measure from the first frame's drift so the camera doesn't jump.
		if (!started) {
			started = true
			lastDrift.copy(drift)
			lastLookDrift.copy(lookDrift)
		}

		camera.position.add(lastDrift.subVectors(drift, lastDrift))
		controls.target.add(lastLookDrift.subVectors(lookDrift, lastLookDrift))
		lastDrift.copy(drift)
		lastLookDrift.copy(lookDrift)
		controls.update()
	})
</script>

<T.PerspectiveCamera
	makeDefault
	position={props.position}
	bind:ref={camera}
>
	<OrbitControls
		target={props.target}
		bind:ref={controls}
	/>
</T.PerspectiveCamera>
