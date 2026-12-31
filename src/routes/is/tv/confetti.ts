import { MathUtils, Quaternion, Vector3 } from 'three/webgpu'
import type { Surface } from './heights'

// ---- Tuning ----
const gravity = 14
/** Air drag on a piece's face and on its edge: it sinks slowly and glides
 * when flat, and drops fast on edge. */
const faceDrag = 0.95
const edgeDrag = 0.12
/** How hard the air turns a piece's face to the wind, making it rock. */
const flutter = 0.9
const spinDrag = 0.7
/** Random nudges from the air, so no two fall alike. */
const gust = 5
const friction = 0.4
const bounce = 0.15
/** Heights that jump by more than this are the side of something. */
const wallHeight = 0.7
/** Seconds of lying still before a piece goes to sleep. */
const settleTime = 0.35
/** Pieces lying flat that keep fidgeting are put to sleep after this long. */
const giveUpTime = 5
/** And the odd one wedged between things, after this long. */
const wedgedTime = 10
/** How hard a piece caught on an edge is drawn off it. */
const slip = 9

/** Points that touch things, as shares of a piece's half size. */
const contacts = [
	[-1, -1],
	[1, -1],
	[1, 1],
	[-1, 1],
	[0, -1],
	[1, 0],
	[0, 1],
	[-1, 0],
	[0, 0],
]
/** The emojis don't quite fill their squares. */
const filled = 0.42

export interface Piece {
	position: Vector3
	rotation: Quaternion
	velocity: Vector3
	/** Axis times speed, in radians a second. */
	spin: Vector3
	size: number
	/** Tiny height of its own, so overlapping pieces don't flicker. */
	lift: number
	/** Seconds spent touching something, and lying still. */
	touching: number
	still: number
	/** Lying still, with nothing left to work out. */
	asleep: boolean
}

export const createPiece = (lift: number): Piece => ({
	position: new Vector3(),
	rotation: new Quaternion(),
	velocity: new Vector3(),
	spin: new Vector3(),
	size: 1,
	lift,
	touching: 0,
	still: 0,
	asleep: false,
})

export const throwPiece = (
	piece: Piece,
	x: number,
	y: number,
	z: number,
	size: number
) => {
	piece.position.set(x, y, z)
	piece.rotation.random()
	piece.velocity.set(
		MathUtils.randFloatSpread(4),
		-MathUtils.randFloat(1, 5),
		MathUtils.randFloatSpread(3)
	)
	piece.spin.randomDirection().multiplyScalar(MathUtils.randFloat(2, 7))
	piece.size = size
	piece.touching = 0
	piece.still = 0
	piece.asleep = false
}

const face = new Vector3()
const right = new Vector3()
const up = new Vector3()
const push = new Vector3()
const normal = new Vector3()
const arm = new Vector3()
const lever = new Vector3()
const pointVelocity = new Vector3()
const slide = new Vector3()
const held = new Vector3()
const turn = new Quaternion()

/** Gives a piece a knock at `arm` from its middle. */
const knock = (piece: Piece, impulse: Vector3, inverseInertia: number) => {
	piece.velocity.add(impulse)
	piece.spin.addScaledVector(lever.crossVectors(arm, impulse), inverseInertia)
}

/** Stops the point at `arm` moving into a surface, with friction along it. */
const collide = (piece: Piece, inverseInertia: number, rub: number) => {
	pointVelocity.crossVectors(piece.spin, arm).add(piece.velocity)
	const into = pointVelocity.dot(normal)
	if (into >= 0) return

	slide.copy(pointVelocity).addScaledVector(normal, -into)
	const weight = 1 + inverseInertia * lever.crossVectors(arm, normal).lengthSq()
	const strength = (-into * (into < -1.5 ? 1 + bounce : 1)) / weight
	knock(piece, push.copy(normal).multiplyScalar(strength), inverseInertia)

	const speed = slide.length()
	if (speed < 1e-4) return
	slide.divideScalar(speed)
	const slideWeight =
		1 + inverseInertia * lever.crossVectors(arm, slide).lengthSq()
	const grip = Math.min(rub * strength, speed / slideWeight)
	knock(piece, push.copy(slide).multiplyScalar(-grip), inverseInertia)
}

const setArm = (piece: Piece, contact: number[]) => {
	const half = piece.size * filled
	return arm
		.copy(right)
		.multiplyScalar(contact[0] * half)
		.addScaledVector(up, contact[1] * half)
}

const setAxes = (piece: Piece) => {
	right.set(1, 0, 0).applyQuaternion(piece.rotation)
	up.set(0, 1, 0).applyQuaternion(piece.rotation)
	face.set(0, 0, 1).applyQuaternion(piece.rotation)
}

const step = (piece: Piece, surface: Surface, dt: number) => {
	const { position, rotation, velocity, spin } = piece
	const inverseInertia = 9 / piece.size ** 2

	// ---- Air ----
	setAxes(piece)
	const through = velocity.dot(face)
	const speed = velocity.length()
	velocity.addScaledVector(velocity, -Math.min(edgeDrag * speed * dt, 0.5))
	velocity.addScaledVector(
		face,
		-through * Math.min((faceDrag - edgeDrag) * speed * dt, 0.5)
	)
	velocity.y -= gravity * dt

	if (piece.touching === 0) {
		spin.addScaledVector(
			lever.crossVectors(face, velocity),
			flutter * through * dt
		)
		const kick = gust * Math.sqrt(dt)
		spin.x += MathUtils.randFloatSpread(kick)
		spin.y += MathUtils.randFloatSpread(kick)
		spin.z += MathUtils.randFloatSpread(kick)
	}
	// Lying flat on something under its middle, rather than caught on an edge
	surface.normalAt(position.x, position.z, normal)
	const supported =
		position.y - surface.heightAt(position.x, position.z) < 0.4 &&
		Math.abs(face.dot(normal)) > 0.9
	const caught = piece.touching > 0.3 && !supported
	const calming = piece.touching > 0 ? (caught ? 1.5 : 5) : spinDrag
	spin.multiplyScalar(Math.exp(-calming * dt))
	spin.clampLength(0, 14)

	// ---- Move ----
	position.addScaledVector(velocity, dt)
	const angle = spin.length() * dt
	if (angle > 1e-6) {
		turn.setFromAxisAngle(push.copy(spin).normalize(), angle)
		rotation.premultiply(turn).normalize()
	}
	setAxes(piece)

	// ---- Touch ----
	let touched = false
	held.set(0, 0, 0)
	for (let pass = 0; pass < 3; pass += 1) {
		for (const contact of contacts) {
			setArm(piece, contact)
			const x = position.x + arm.x
			const z = position.z + arm.z
			const height = surface.heightAt(x, z)
			const depth = height + piece.lift - (position.y + arm.y)
			if (depth <= 0) continue

			if (depth > wallHeight && height > surface.floorY + wallHeight) {
				// Into the side of something: back out the way that's open
				surface.wallAt(x, z, position.y + arm.y, normal)
				if (normal.lengthSq() === 0) continue
				position.addScaledVector(normal, 0.06)
			} else {
				surface.normalAt(x, z, normal)
				touched = true
			}
			held.add(arm)
			collide(piece, inverseInertia, caught ? 0.02 : friction)
		}
	}

	// Whatever is still under the surface is lifted clear of it
	let sunk = 0
	for (const contact of contacts) {
		setArm(piece, contact)
		const depth =
			surface.heightAt(position.x + arm.x, position.z + arm.z) +
			piece.lift -
			(position.y + arm.y)
		if (depth <= wallHeight) sunk = Math.max(sunk, depth)
		// Nothing may ever go through the floor, however fast it swings
		const floor = surface.floorY + piece.lift - (position.y + arm.y)
		sunk = Math.max(sunk, floor)
	}
	position.y += sunk

	// Draw it away from whatever it's caught on
	held.y = 0
	if (caught && held.lengthSq() > 1e-4) {
		velocity.addScaledVector(held.normalize(), -slip * dt)
	}

	// ---- Settle ----
	if (touched) piece.touching += dt
	else if (piece.touching > 0 && velocity.y < -1.5) piece.touching = 0

	const calm =
		touched && supported && velocity.lengthSq() < 0.12 && spin.lengthSq() < 0.25
	piece.still = calm ? piece.still + dt : 0
	piece.asleep =
		piece.still > settleTime ||
		piece.touching > (supported ? giveUpTime : wedgedTime)
}

/** Moves a piece on by `delta` seconds, in steps small enough to be stable. */
export const updatePiece = (piece: Piece, surface: Surface, delta: number) => {
	const time = Math.min(delta, 0.05)
	const steps = Math.max(1, Math.ceil(time / 0.018))
	for (let i = 0; i < steps && !piece.asleep; i += 1) {
		step(piece, surface, time / steps)
	}
}
