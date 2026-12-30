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
import { NUMBER_COLUMNS, NUMBER_ROWS, type Cards } from './cards'
import { Channel } from './director'

type Float = Node<'float'>
type Vec2 = Node<'vec2'>
type Vec3 = Node<'vec3'>

export interface ChannelSources {
	webcam: Texture
	signals: Signals
	cards: Cards
}

export const createChannelUniforms = () => ({
	/** Steps the test card's colours along; bump it on a beat. */
	cardShift: uniform(0),
	/** How far the viewer has flown down the tunnel. */
	travel: uniform(0),
	/** Seconds, for channels that move at a steady pace. */
	clock: uniform(0),
	/** Advances the game of Pong; faster with more energy. */
	play: uniform(0),
	/** 0..1 bass level. */
	bass: uniform(0),
	/** Seconds until the New Year; negative once it has begun. */
	remaining: uniform(10),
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

/** One of three colours, by variant. The first is the channel's usual one. */
const byVariant = (variant: Float, colors: [Vec3, Vec3, Vec3]): Vec3 => {
	const which = mod(variant, 3)
	return select(
		which.lessThan(0.5),
		colors[0],
		select(which.lessThan(1.5), colors[1], colors[2])
	)
}

const scopePicture = (uv: Vec2, variant: Float, signals: Signals): Vec3 => {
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

	const phosphor = byVariant(variant, [
		vec3(0.12, 1, 0.3),
		vec3(0.1, 0.75, 1),
		vec3(1, 0.5, 0.08),
	])
	return phosphor.mul(line.add(halo).add(grid)).add(vec3(0.4).mul(line))
}

const barsPicture = (uv: Vec2, variant: Float, signals: Signals): Vec3 => {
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
		byVariant(variant, [
			vec3(0.05, 0.9, 0.35),
			vec3(0.1, 0.3, 1),
			vec3(0.9, 0.35, 0.02),
		]),
		select(
			height.lessThan(0.8),
			byVariant(variant, [
				vec3(1, 0.75, 0.05),
				vec3(0.6, 0.15, 1),
				vec3(1, 0.6, 0.05),
			]),
			byVariant(variant, [
				vec3(1, 0.1, 0.12),
				vec3(1, 0.15, 0.6),
				vec3(1, 0.9, 0.5),
			])
		)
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

const tunnelPicture = (
	uv: Vec2,
	wall: Float,
	variant: Float,
	travel: Float
): Vec3 => {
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
		vec3(0, 2.1, 4.2)
			.add(depth.mul(0.7))
			.add(travel.mul(0.3))
			.add(variant.mul(1.3))
	)
		.mul(0.5)
		.add(0.5)
	return palette
		.mul(palette)
		.mul(checker.mul(0.9).add(0.1))
		.mul(smoothstep(0.03, 0.3, r))
}

/** Centred coordinates with square units; y runs down, -0.5 to 0.5. */
const centred = (uv: Vec2, wall: Float) =>
	uv.sub(0.5).mul(vec2(mix(1.3, 2.25, wall), 1))

/** 0..1 and back, in straight lines, once per unit of `t`. */
const bounce = (t: Float) => abs(fract(t).mul(2).sub(1))

/** A repeatable 0..1 value for a small whole number. */
const random = (n: Float) => fract(sin(n.mul(12.9898).add(4.1)).mul(437.585))

/** 1 inside a box, 0 outside. */
const box = (p: Vec2, center: Vec2, halfWidth: number, halfHeight: number) => {
	const d = abs(p.sub(center))
	return step(d.x, halfWidth).mul(step(d.y, halfHeight))
}

/** A digit from 0 to 9; `q` runs 0..1 across it. */
const digitMask = (number: Float, q: Vec2, cards: Cards): Float => {
	const cell = vec2(
		mod(number, NUMBER_COLUMNS),
		floor(number.div(NUMBER_COLUMNS))
	)
	const at = cell
		.add(q.clamp(0.01, 0.99))
		.div(vec2(NUMBER_COLUMNS, NUMBER_ROWS))
	const inside = box(q, vec2(0.5, 0.5), 0.49, 0.49)
	return texture(cards.numbers, vec2(at.x, at.y.oneMinus())).r.mul(inside)
}

/** A giant eye that looks around the room and widens with the bass. */
const eyePicture = (
	uv: Vec2,
	wall: Float,
	variant: Float,
	{ clock, bass }: ChannelUniforms
): Vec3 => {
	const p = centred(uv, wall)
	const time = clock.add(variant.mul(2.7))

	// Dart to a new spot, then hold it
	const beat = time.mul(0.7)
	const glance = (offset: number) => {
		const from = random(floor(beat).add(offset))
		const to = random(floor(beat).add(1 + offset))
		return mix(from, to, smoothstep(0, 0.12, fract(beat))).sub(0.5)
	}
	const gaze = vec2(glance(0).mul(mix(0.42, 0.9, wall)), glance(37).mul(0.16))

	// Shut briefly every few seconds
	const blink = smoothstep(0, 0.025, abs(fract(time.mul(0.23)).sub(0.5)))
	const across = p.x.div(mix(0.6, 1.08, wall))
	const lid = float(1)
		.sub(across.mul(across))
		.max(0)
		.mul(0.4)
		.mul(blink.mul(0.97).add(0.03))
	const open = smoothstep(0.012, -0.012, abs(p.y).sub(lid))

	const toIris = p.sub(gaze)
	const r = length(toIris)
	const angle = atan(toIris.y, toIris.x)
	const streaks = sin(angle.mul(23)).mul(sin(angle.mul(14).add(1)))
	const irisColor = byVariant(variant, [
		vec3(0.05, 0.55, 0.75),
		vec3(0.25, 0.6, 0.1),
		vec3(0.75, 0.3, 0.03),
	]).mul(streaks.mul(0.35).add(0.75))

	const white = vec3(0.8, 0.76, 0.7).mul(
		smoothstep(0, 0.2, lid.sub(abs(p.y)))
			.mul(0.6)
			.add(0.4)
	)
	const iris = smoothstep(0.215, 0.2, r)
	const rim = smoothstep(0.16, 0.21, r).mul(0.8).oneMinus()
	const pupil = smoothstep(0.01, -0.01, r.sub(bass.mul(0.09).add(0.055)))
	const glint = smoothstep(0.035, 0.025, length(toIris.sub(vec2(-0.07, -0.08))))

	const ball = mix(
		mix(mix(white, irisColor.mul(rim), iris), vec3(0.004), pupil),
		vec3(1.2),
		glint
	)
	const crease = smoothstep(0.03, 0, abs(abs(p.y).sub(lid.add(0.05))))
	const skin = vec3(0.22, 0.045, 0.09).mul(crease.mul(0.6).oneMinus())
	return mix(skin, ball, open)
}

/** Pong, playing itself. */
const pongPicture = (
	uv: Vec2,
	variant: Float,
	play: Float,
	cards: Cards
): Vec3 => {
	const t = play.add(variant.mul(3.3))
	const ball = vec2(
		bounce(t.mul(0.5)).mul(0.82).add(0.09),
		bounce(t.mul(0.37).add(0.2)).mul(0.88).add(0.06)
	)

	// Paddles wander while the ball is away and are always there to meet it
	const paddle = (distance: Float, wander: number) =>
		ball.y.add(sin(t.mul(wander)).mul(distance).mul(0.45)).clamp(0.12, 0.88)
	const left = paddle(ball.x.sub(0.09), 1.7)
	const right = paddle(float(0.91).sub(ball.x), 2.3)

	const net = step(abs(uv.x.sub(0.5)), 0.006).mul(
		step(fract(uv.y.mul(14)), 0.55)
	)
	const score = (speed: number, x: number) =>
		digitMask(
			mod(floor(t.mul(speed)), 10),
			uv.sub(vec2(x, 0.05)).div(vec2(0.15, 0.2)),
			cards
		)

	return vec3(0.85, 0.95, 0.9).mul(
		box(uv, ball, 0.016, 0.022)
			.add(box(uv, vec2(0.06, left), 0.013, 0.09))
			.add(box(uv, vec2(0.94, right), 0.013, 0.09))
			.add(net.mul(0.6))
			.add(score(0.09, 0.27))
			.add(score(0.06, 0.58))
			.clamp(0, 1)
			.add(0.012)
	)
}

/** Slow blobs of colour, in the hard-edged bands of an old home computer. */
const plasmaPicture = (
	uv: Vec2,
	wall: Float,
	variant: Float,
	travel: Float
): Vec3 => {
	const p = centred(uv, wall)
	const t = travel.mul(0.45).add(variant.mul(5))
	const drift = vec2(sin(t.mul(0.5)), cos(t.mul(0.4))).mul(0.4)
	const waves = sin(p.x.mul(6).add(t))
		.add(sin(p.y.mul(7).sub(t.mul(1.3))))
		.add(sin(p.x.add(p.y).mul(5).add(t.mul(0.7))))
		.add(sin(length(p.add(drift)).mul(9).sub(t)))
	const bands = floor(waves.mul(3)).div(3)
	const color = cos(
		vec3(0, 2.1, 4.2).add(bands.mul(1.1)).add(t.mul(0.2)).add(variant)
	)
		.mul(0.5)
		.add(0.5)
	return color.mul(color).mul(0.9)
}

/** Each blip follows a slice of the spectrum, swelling as it gets louder. */
const radarPicture = (
	uv: Vec2,
	wall: Float,
	variant: Float,
	clock: Float,
	signals: Signals
): Vec3 => {
	const p = centred(uv, wall)
	const r = length(p)
	const turn = Math.PI * 2
	const inside = smoothstep(0.465, 0.455, r)

	// 0 right at the beam, up to 1 just ahead of it
	const behind = fract(
		clock.mul(1.7).add(variant).sub(atan(p.y, p.x)).div(turn)
	)
	const trail = behind.oneMinus().pow(7).mul(0.45)
	const beam = smoothstep(0.008, 0, behind)

	const line = (distance: Float) => smoothstep(0.006, 0.001, abs(distance))
	const grid = line(r.sub(0.15))
		.add(line(r.sub(0.3)))
		.add(line(r.sub(0.455)))
		.add(line(p.x))
		.add(line(p.y))
		.clamp(0, 1)
		.mul(0.22)

	let blips: Float = float(0)
	for (let i = 0; i < 5; i += 1) {
		const seed = variant.mul(5).add(i * 3.1)
		const angle = random(seed).mul(turn)
		const at = vec2(cos(angle), sin(angle)).mul(
			random(seed.add(11)).mul(0.28).add(0.11)
		)
		const level = texture(signals.bars, vec2((i * 2 + 1.5) / BAR_COUNT, 0.5)).r
		const size = level.mul(0.035).add(0.012)
		blips = blips.add(smoothstep(size, size.mul(0.5), length(p.sub(at))))
	}

	const light = grid
		.add(trail)
		.add(beam.mul(0.6))
		.add(blips.mul(exp(behind.mul(-3))).mul(1.3))
	return vec3(1, 0.42, 0.05).mul(light.mul(inside).add(0.01))
}

/** A number from 0 to 99; `q` runs 0..1 across it. */
const numberMask = (number: Float, q: Vec2, cards: Cards): Float => {
	const half = (digit: Float, x: number) =>
		digitMask(digit, q.sub(vec2(x, 0.5)).div(0.86).add(0.5), cards)
	const pair = half(floor(number.div(10)), 0.21).max(
		half(mod(number, 10), 0.79)
	)
	return select(number.lessThan(9.5), digitMask(number, q, cards), pair)
}

const standByPicture = (uv: Vec2, clock: Float, cards: Cards): Vec3 => {
	// The card trembles a little, like tape
	const sway = sin(uv.y.mul(24).add(clock.mul(3))).mul(0.0025)
	return texture(
		cards.standBy,
		vec2(uv.x.add(sway), uv.y.oneMinus()).clamp(0, 1)
	).rgb.mul(0.9)
}

/** An old film leader counting down the seconds, then fireworks. */
const newYearPicture = (
	uv: Vec2,
	wall: Float,
	remaining: Float,
	cards: Cards
): Vec3 => {
	const p = centred(uv, wall)
	const r = length(p)

	// Hold each number for its second: 10 shows from 10 down to 9
	const number = remaining.ceil().clamp(1, 99)
	const second = fract(remaining).oneMinus()
	// Clockwise from the top, 0..1
	const around = fract(atan(p.x, p.y.negate()).div(Math.PI * 2))
	const swept = step(around, second)
	const line = (distance: Float) => smoothstep(0.009, 0.004, abs(distance))
	const ink = line(p.x)
		.add(line(p.y))
		.mul(0.7)
		.add(line(r.sub(0.36)))
		.add(line(r.sub(0.41)))
		.add(numberMask(number, p.div(0.62).add(0.5), cards).mul(2))
		.clamp(0, 1)
	const leader = mix(
		mix(vec3(0.62, 0.5, 0.3), vec3(0.36, 0.24, 0.12), swept),
		vec3(0.02, 0.012, 0.02),
		ink
	)

	let sparks: Vec3 = vec3(0)
	for (let i = 0; i < 5; i += 1) {
		const life = remaining
			.negate()
			.mul(0.8)
			.add(i * 0.37)
		const seed = floor(life)
			.mul(7)
			.add(i * 13)
		const age = fract(life)
		const toBurst = p.sub(
			vec2(
				random(seed)
					.sub(0.5)
					.mul(mix(1.1, 1.9, wall)),
				random(seed.add(3)).sub(0.5).mul(0.8)
			)
		)
		const from = length(toBurst)
		const spokes = cos(atan(toBurst.y, toBurst.x).mul(14))
			.mul(0.5)
			.add(0.5)
			.pow(3)
		// Rays spread quickly at first and leave a short tail
		const reach = age.sqrt().mul(0.36)
		const ray = smoothstep(reach, reach.sub(0.015), from).mul(
			smoothstep(reach.mul(0.45), reach, from)
		)
		const hue = random(seed.add(5)).mul(6.28)
		const color = cos(vec3(0, 2.1, 4.2).add(hue))
			.mul(0.5)
			.add(0.6)
		sparks = sparks.add(color.mul(ray).mul(spokes).mul(age.oneMinus()).mul(1.6))
	}
	const lettering = texture(cards.newYear, vec2(uv.x, uv.y.oneMinus())).rgb
	const party = vec3(0.006, 0.006, 0.03).add(sparks).add(lettering)

	return select(remaining.greaterThan(0), leader, party)
}

/**
 * The picture on a channel. Colours are linear. `variant` tells apart sets on
 * the same channel by colour or timing; 0 is the channel's usual look.
 */
export const createPicture = (
	channel: Float,
	uv: Vec2,
	wall: Float,
	variant: Float,
	sources: ChannelSources,
	uniforms: ChannelUniforms
): Vec3 => {
	const pictures: Record<number, Vec3> = {
		[Channel.Webcam]: webcamPicture(uv, wall, sources.webcam),
		[Channel.Scope]: scopePicture(uv, variant, sources.signals),
		[Channel.Bars]: barsPicture(uv, variant, sources.signals),
		[Channel.TestCard]: testCardPicture(
			uv,
			uniforms.cardShift.add(mod(variant.mul(3), 7))
		),
		[Channel.Tunnel]: tunnelPicture(uv, wall, variant, uniforms.travel),
		[Channel.Eye]: eyePicture(uv, wall, variant, uniforms),
		[Channel.Pong]: pongPicture(uv, variant, uniforms.play, sources.cards),
		[Channel.Plasma]: plasmaPicture(uv, wall, variant, uniforms.travel),
		[Channel.Radar]: radarPicture(
			uv,
			wall,
			variant,
			uniforms.clock,
			sources.signals
		),
		[Channel.StandBy]: standByPicture(uv, uniforms.clock, sources.cards),
		[Channel.NewYear]: newYearPicture(
			uv,
			wall,
			uniforms.remaining,
			sources.cards
		),
	}

	// Weigh them rather than branch: textures can't be sampled in a branch
	// that differs between pixels.
	return Object.entries(pictures).reduce<Vec3>(
		(sum, [id, picture]) =>
			sum.add(picture.mul(step(abs(channel.sub(Number(id))), 0.5))),
		vec3(0)
	)
}
