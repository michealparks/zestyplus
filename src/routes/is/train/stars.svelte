<script lang="ts">
	import * as THREE from 'three/webgpu'
	import {
		instancedBufferAttribute,
		sin,
		time,
		uv,
		float,
		smoothstep,
	} from 'three/tsl'

	import { T } from '@threlte/core/webgpu'

	/*
	 * A night sky reads as real when most stars are faint pinpricks and only a
	 * few are bright, when they're soft points of light rather than discs, when
	 * they twinkle gently and out of step, and when they bunch into a band
	 * instead of being spread evenly.
	 */

	const count = 6000
	// Inside the camera's far plane. Stars are a fixed size on screen and move
	// with the camera, so their distance doesn't show.
	const radius = 200
	/** Fraction of stars gathered into a faint band across the sky. */
	const bandFraction = 0.45
	/** How tightly band stars hug the band's centre line (radians). */
	const bandWidth = 0.12

	const positions = new Float32Array(count * 3)
	const colors = new Float32Array(count * 3)
	const sizes = new Float32Array(count)
	const twinkle = new Float32Array(count * 2)

	const direction = new THREE.Vector3()
	const color = new THREE.Color()

	// The band runs along a tilted great circle.
	const bandNormal = new THREE.Vector3(0.35, 1, 0.55).normalize()
	const bandU = new THREE.Vector3(1, 0, 0).cross(bandNormal).normalize()
	const bandV = new THREE.Vector3().crossVectors(bandNormal, bandU)

	/** Roughly normal-distributed random number (mean 0, sd ~1). */
	const gaussian = () =>
		(Math.random() + Math.random() + Math.random() + Math.random() - 2) * 1.7

	for (let i = 0; i < count; i++) {
		const inBand = Math.random() < bandFraction

		if (inBand) {
			const angle = Math.random() * Math.PI * 2
			const offset = gaussian() * bandWidth
			direction
				.copy(bandU)
				.multiplyScalar(Math.cos(angle) * Math.cos(offset))
				.addScaledVector(bandV, Math.sin(angle) * Math.cos(offset))
				.addScaledVector(bandNormal, Math.sin(offset))
		} else {
			direction.randomDirection()
		}

		// Keep stars above the horizon; the ground hides the rest anyway.
		if (direction.y < 0) direction.y = -direction.y

		positions[i * 3] = direction.x * radius
		positions[i * 3 + 1] = direction.y * radius
		positions[i * 3 + 2] = direction.z * radius

		// Brightness follows a steep curve: lots of faint stars, a few bright
		// ones. Band stars are mostly distant and dim.
		const t = Math.pow(Math.random(), inBand ? 5 : 3)
		const brightness = 0.25 + t * 0.75
		sizes[i] = 1.2 + t * 4.5

		// Star-like colours: mostly near-white, some warm, a few blue-white.
		const p = Math.random()
		if (p < 0.65) {
			color.setHSL(0.13, 0.05 + Math.random() * 0.1, 0.85)
		} else if (p < 0.85) {
			color.setHSL(0.08, 0.3 + Math.random() * 0.2, 0.75)
		} else {
			color.setHSL(0.6, 0.3 + Math.random() * 0.25, 0.8)
		}
		color.multiplyScalar(brightness)
		colors[i * 3] = color.r
		colors[i * 3 + 1] = color.g
		colors[i * 3 + 2] = color.b

		// Each star twinkles at its own speed and phase.
		twinkle[i * 2] = 0.6 + Math.random() * 2.4
		twinkle[i * 2 + 1] = Math.random() * Math.PI * 2
	}

	const positionAttribute = new THREE.InstancedBufferAttribute(positions, 3)
	const colorAttribute = new THREE.InstancedBufferAttribute(colors, 3)
	const sizeAttribute = new THREE.InstancedBufferAttribute(sizes, 1)
	const twinkleAttribute = new THREE.InstancedBufferAttribute(twinkle, 2)

	const starTwinkle = instancedBufferAttribute<'vec2'>(twinkleAttribute)
	// Gentle flicker in brightness: 70-100%.
	const flicker = sin(time.mul(starTwinkle.x).add(starTwinkle.y))
		.mul(0.15)
		.add(0.85)

	// Soft point of light: a bright core falling off smoothly to the edge.
	const distanceFromCentre = uv().sub(0.5).length().mul(2)
	const glow = smoothstep(float(1), float(0), distanceFromCentre).pow(2.5)

	const material = new THREE.PointsNodeMaterial({
		colorNode: instancedBufferAttribute<'vec3'>(colorAttribute).mul(flicker),
		opacityNode: glow,
		positionNode: instancedBufferAttribute<'vec3'>(positionAttribute),
		sizeNode: instancedBufferAttribute<'float'>(sizeAttribute),
		sizeAttenuation: false,
		transparent: true,
		depthWrite: false,
		blending: THREE.AdditiveBlending,
		fog: false,
	})

	const stars = new THREE.Sprite(material)
	stars.count = count
	stars.frustumCulled = false
</script>

<T is={stars} />
