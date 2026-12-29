import { Vector2 } from 'three/webgpu'
import {
	Fn,
	dot,
	exp,
	float,
	floor,
	fract,
	mix,
	mod,
	sin,
	smoothstep,
	step,
	uniform,
	vec2,
	vec3,
} from 'three/tsl'
import type Node from 'three/src/nodes/core/Node.js'

// Sine-free hash (Dave Hoskins, "Hash without Sine"); the classic
// fract(sin(dot(...))) one leaves diagonal streaks in the static.
const hash = (p: Node<'vec2'>) => {
	const p3 = fract(vec3(p.x, p.y, p.x).mul(0.1031)).toVar()
	p3.addAssign(dot(p3, p3.yzx.add(33.33)))
	return fract(p3.x.add(p3.y).mul(p3.z))
}

/**
 * Animated CRT static, as a colour node to emit from a screen. `screenUV`
 * runs 0..1 across the picture. Every uniform is meant to be driven from
 * audio each frame; see the TV page for how they map to the analyser.
 * `seed` desyncs screens that share the material (e.g. per instance).
 */
export const createStatic = (
	screenUV: Node<'vec2'>,
	seed: Node<'float'> = float(0)
) => {
	const uniforms = {
		/** Seconds; drives the static's frame and the tearing. */
		time: uniform(0),
		/** Overall phosphor brightness. */
		brightness: uniform(0.15),
		/** Horizontal line tearing, in screen widths. */
		tear: uniform(0.005),
		/** RGB separation of the static, in grain cells. */
		chroma: uniform(0),
		/** Position of the rolling sync bar (wraps at 1). */
		roll: uniform(0),
		/** Grain resolution of the static. */
		grain: uniform(new Vector2(320, 240)),
		/** Horizontal-hold warp envelope (0..1): the picture bends sideways. */
		warp: uniform(0),
		/** Phase of the warp's rolling wave; advance it to move the bend. */
		warpPhase: uniform(0),
		/** Bump once per warp; picks afresh which screens it hits. */
		warpEvent: uniform(0),
	}

	const scanlines = 240
	const barrel = 0.05

	const node = Fn(() => {
		// Barrel-distort like curved CRT glass.
		const p = screenUV.mul(2).sub(1)
		const r2 = dot(p, p)
		const curved = p.mul(r2.mul(barrel).add(1))
		const st = curved.mul(0.5).add(0.5)

		// 30 fps static; wrapped so the hash input stays small (GPU sin precision).
		const frame = mod(floor(uniforms.time.mul(30)).add(seed.mul(131)), 997)

		// Each scanline jitters sideways on its own.
		const row = floor(st.y.mul(scanlines))
		const tear = hash(vec2(row, frame)).sub(0.5).mul(uniforms.tear)

		// Losing horizontal hold: the raster bends sideways in a rolling wave.
		// Only some screens catch each warp, chosen per event.
		const caught = step(
			hash(vec2(seed.mul(7.3).add(1), uniforms.warpEvent)),
			0.6
		)
		const warp = uniforms.warp.mul(caught)
		const wave = sin(st.y.mul(7).add(uniforms.warpPhase).add(seed.mul(3)))
			.mul(0.65)
			.add(
				sin(st.y.mul(19).sub(uniforms.warpPhase.mul(1.7)).add(seed)).mul(0.35)
			)
		const bend = wave.mul(warp)
		const x = st.x.add(bend.mul(0.12)).add(tear)

		// Noise is shapeless, so show the bend through what it moves: the
		// raster's edges (a wavy black gap opens beside them) and streaks,
		// where the grain smears sideways and burns brighter.
		const raster = smoothstep(-0.01, 0.01, x).mul(smoothstep(1.01, 0.99, x))
		const smear = bend.abs().mul(8).add(1)
		const streak = bend.abs().mul(0.6).add(1)

		const cell = floor(vec2(x.div(smear), st.y).mul(uniforms.grain))
		const offset = vec2(frame.mul(17), frame.mul(59))
		const noise = (dx: Node<'float'>) => hash(cell.add(vec2(dx, 0)).add(offset))

		const g = noise(float(0))
		const rgb = vec3(
			noise(floor(uniforms.chroma)),
			g,
			noise(floor(uniforms.chroma).negate())
		)

		// Mostly grey static, with colour fringing as chroma rises.
		const color = mix(vec3(g), rgb, uniforms.chroma.div(3).clamp(0, 1))

		// Dark gaps between scanlines.
		const scan = sin(st.y.mul(scanlines * Math.PI))
			.abs()
			.mul(0.35)
			.add(0.65)

		// Bright band rolling down the screen.
		const d = fract(st.y.add(uniforms.roll).add(seed.mul(0.37))).sub(0.5)
		const bar = exp(d.mul(d).mul(-120)).mul(0.25)

		// Darker toward the edges of the tube.
		const vignette = float(1).sub(r2.mul(0.35))

		// Slightly cool phosphor.
		const tint = vec3(0.85, 1, 0.95)

		return (
			color
				.mul(scan)
				.mul(uniforms.brightness)
				.add(bar.mul(uniforms.brightness))
				.mul(vignette)
				.mul(tint)
				.mul(streak)
				.mul(raster)
				// Emission now goes through tone mapping; lift it to stay punchy.
				.mul(1.8)
		)
	})()

	return { node, uniforms }
}
