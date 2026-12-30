import type { Texture } from 'three/webgpu'
import {
	abs,
	atan,
	cos,
	exp,
	float,
	floor,
	fract,
	length,
	mix,
	mod,
	select,
	sin,
	smoothstep,
	step,
	texture,
	uniform,
	vec2,
	vec3,
} from 'three/tsl'
import type Node from 'three/src/nodes/core/Node.js'
import { BAR_COUNT, WAVE_POINTS, type Signals } from './signals'
import { Channel } from './director'

type Float = Node<'float'>
type Vec2 = Node<'vec2'>
type Vec3 = Node<'vec3'>

export interface ChannelSources {
	webcam: Texture
	signals: Signals
}

export const createChannelUniforms = () => ({
	/** Steps the test card's colours along; bump it on a beat. */
	cardShift: uniform(0),
	/** How far the viewer has flown down the tunnel. */
	travel: uniform(0),
})

export type ChannelUniforms = ReturnType<typeof createChannelUniforms>

/** You, in smeary black and white, as if the set is watching the room. */
const webcamPicture = (uv: Vec2, wall: Float, source: Texture): Vec3 => {
	// Mirrored. The wall is far wider than the video, so crop to its middle.
	const x = uv.x.oneMinus()
	const y = uv.y.oneMinus()
	const at = vec2(x, mix(y, y.sub(0.5).mul(0.5).add(0.5), wall))
	const grey = (dx: number) =>
		texture(source, at.add(vec2(dx, 0))).rgb.dot(vec3(0.3, 0.59, 0.11))

	const picture = grey(0)
		.mul(0.5)
		.add(grey(0.012).mul(0.3))
		.add(grey(0.035).mul(0.2))
	return vec3(0.85, 0.95, 1).mul(smoothstep(0.01, 0.7, picture))
}

const scopePicture = (uv: Vec2, signals: Signals): Vec3 => {
	const heightAt = (x: Float) =>
		texture(signals.wave, vec2(x, 0.5)).r.sub(0.5).mul(0.8).add(0.5)

	// Divide by the slope so steep parts of the trace don't get thicker
	const dx = 1 / WAVE_POINTS
	const slope = heightAt(uv.x.add(dx))
		.sub(heightAt(uv.x.sub(dx)))
		.div(dx * 2)
	const distance = abs(uv.y.oneMinus().sub(heightAt(uv.x))).div(
		slope.mul(slope).add(1).sqrt()
	)

	const line = exp(distance.mul(distance).mul(-9000))
	const halo = exp(distance.mul(-16)).mul(0.3)
	const cell = abs(fract(uv.mul(vec2(8, 6))).sub(0.5))
	const grid = step(0.48, cell.x.max(cell.y)).mul(0.07)

	return vec3(0.12, 1, 0.3)
		.mul(line.add(halo).add(grid))
		.add(vec3(0.4).mul(line))
}

const barsPicture = (uv: Vec2, signals: Signals): Vec3 => {
	const rows = 10
	const grid = vec2(uv.x, uv.y.oneMinus()).mul(vec2(BAR_COUNT, rows))
	const cell = floor(grid)
	const level = texture(
		signals.bars,
		vec2(cell.x.add(0.5).div(BAR_COUNT), 0.5)
	).r
	const height = cell.y.add(0.5).div(rows)

	const inside = fract(grid)
	const block = step(0.1, inside.x)
		.mul(step(inside.x, 0.9))
		.mul(step(0.14, inside.y))
		.mul(step(inside.y, 0.86))

	const color = select(
		height.lessThan(0.5),
		vec3(0.05, 0.9, 0.35),
		select(height.lessThan(0.8), vec3(1, 0.75, 0.05), vec3(1, 0.1, 0.12))
	)
	const lit = step(height, level)
	return color
		.mul(block)
		.mul(lit.mul(0.95).add(0.05))
		.add(vec3(0, 0.004, 0.02))
}

const testCardPicture = (uv: Vec2, shift: Float): Vec3 => {
	// White, yellow, cyan, green, magenta, red, blue: counting down in binary,
	// with green the slowest bit and blue the fastest
	const bar = (index: Float) => {
		const n = mod(index, 7)
		return vec3(
			step(mod(floor(n.div(2)), 2), 0.5),
			step(n, 3.5),
			step(mod(n, 2), 0.5)
		).mul(0.75)
	}
	const column = floor(uv.x.clamp(0, 0.999).mul(7))
	const main = bar(column.add(shift))
	const strip = select(
		mod(column, 2).lessThan(0.5),
		bar(float(13).sub(column).sub(shift.mod(7))),
		vec3(0.015)
	)
	const steps = vec3(floor(uv.x.mul(6)).div(5).pow(2).mul(0.8))

	return select(
		uv.y.lessThan(0.67),
		main,
		select(uv.y.lessThan(0.76), strip, steps)
	)
}

const tunnelPicture = (uv: Vec2, wall: Float, travel: Float): Vec3 => {
	const p = uv.sub(0.5).mul(vec2(1.3, 1))
	const wobble = vec2(sin(travel.mul(0.5)), cos(travel.mul(0.37))).mul(0.08)
	const q = p.add(wobble)
	const r = length(q).max(0.02)
	// Each set only sees a sliver of the wall, so pack more into it
	const depth = float(0.35)
		.div(r)
		.mul(mix(1, 4, wall))
		.add(travel)
	const angle = atan(q.y, q.x)

	const rings = smoothstep(-0.15, 0.15, sin(depth.mul(5)))
	// A whole number of spokes, so they meet up where the angle wraps
	const spokes = smoothstep(
		-0.15,
		0.15,
		sin(angle.mul(mix(6, 14, wall)).add(depth.mul(1.5)))
	)
	const checker = abs(rings.sub(spokes))

	const palette = cos(
		vec3(0, 2.1, 4.2).add(depth.mul(0.7)).add(travel.mul(0.3))
	)
		.mul(0.5)
		.add(0.5)
	return palette
		.mul(palette)
		.mul(checker.mul(0.9).add(0.1))
		.mul(smoothstep(0.03, 0.3, r))
}

/** The picture on a channel. Colours are linear. */
export const createPicture = (
	channel: Float,
	uv: Vec2,
	wall: Float,
	sources: ChannelSources,
	uniforms: ChannelUniforms
): Vec3 => {
	const pictures: Record<number, Vec3> = {
		[Channel.Webcam]: webcamPicture(uv, wall, sources.webcam),
		[Channel.Scope]: scopePicture(uv, sources.signals),
		[Channel.Bars]: barsPicture(uv, sources.signals),
		[Channel.TestCard]: testCardPicture(uv, uniforms.cardShift),
		[Channel.Tunnel]: tunnelPicture(uv, wall, uniforms.travel),
	}

	// Weigh them rather than branch: textures can't be sampled in a branch
	// that differs between pixels.
	return Object.entries(pictures).reduce<Vec3>(
		(sum, [id, picture]) =>
			sum.add(picture.mul(step(abs(channel.sub(Number(id))), 0.5))),
		vec3(0)
	)
}
