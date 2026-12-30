import type { VideoTexture } from 'three/webgpu'
import {
	HalfFloatType,
	MeshBasicNodeMaterial,
	MeshStandardNodeMaterial,
	NearestFilter,
	NoBlending,
	QuadMesh,
	RenderTarget,
	Vector2,
} from 'three/webgpu'
import {
	Fn,
	floor,
	length,
	materialColor,
	max,
	mix,
	smoothstep,
	step,
	texture,
	uniform,
	uv,
	vec2,
	vec4,
} from 'three/tsl'
import type Node from 'three/src/nodes/core/Node.js'
import { useTask, useThrelte } from '@threlte/core/webgpu'

interface MotionShaderOptions {
	/** Size of one pixelation block, in pixels. */
	pixelSize?: number
	/** How much a block's colour must change (0..√3) to count as motion. */
	threshold?: number
	/** 0..1, how much of the previous frame's motion lingers each frame. */
	persistence?: number
	/**
	 * Roughly how many seconds a block takes to ease to a new colour. Changes
	 * are instant at 0.
	 */
	smoothing?: number
	/** 0..1, how strongly the webcam shows over the material's own colour. */
	strength?: number
	/**
	 * How much of the surface the video covers, as a fraction of its width and
	 * height. The video is centred and fades out towards its edges. Covers the
	 * whole surface, without fading, when left out.
	 */
	coverage?: [width: number, height: number]
}

/**
 * Pixelates the webcam and shows it only where there is motion: every frame an
 * offscreen pass compares the pixelated video with the previous frame and
 * writes `vec4(colour, motionHistory)` into one of two ping-ponged render
 * targets. The returned material blends the latest frame over its own colour
 * by that history, so still areas show the material and moving areas show the
 * webcam, fading out over a few frames.
 */
export const createWebcamMotionMaterial = (
	videoTexture: VideoTexture,
	{
		pixelSize = 20,
		threshold = 0.1,
		persistence = 0.9,
		smoothing = 0,
		strength = 1,
		coverage,
	}: MotionShaderOptions = {}
) => {
	const { renderer } = useThrelte()
	const width = 640
	const height = 480

	// Half floats so the fading history can decay below 1/255 instead of
	// getting stuck at the smallest 8-bit value.
	const targetOptions = {
		type: HalfFloatType,
		minFilter: NearestFilter,
		magFilter: NearestFilter,
		depthBuffer: false,
	}
	let readTarget = new RenderTarget(width, height, targetOptions)
	let writeTarget = new RenderTarget(width, height, targetOptions)

	const uResolution = uniform(new Vector2(width, height))
	const uPixelSize = uniform(pixelSize)
	const uThreshold = uniform(threshold)
	const uPersistence = uniform(persistence)
	/** How far blocks move towards their new colour this frame. */
	const uBlend = uniform(1)
	const uStrength = uniform(strength)

	const uVideo = texture(videoTexture)
	const uPrevFrame = texture(readTarget.texture)
	const uLatestFrame = texture(writeTarget.texture)

	// Snap a UV to the centre of its pixelation block.
	const pixelate = (coord: Node<'vec2'>) => {
		const block = uPixelSize.div(uResolution)
		return floor(coord.div(block)).add(0.5).mul(block)
	}

	// Offscreen pass: pixelate + motion detection + history.
	const motionMaterial = new MeshBasicNodeMaterial()
	motionMaterial.blending = NoBlending
	motionMaterial.fragmentNode = Fn(() => {
		const blockUv = pixelate(uv())

		const curr = uVideo.sample(blockUv)
		const prev = uPrevFrame.sample(blockUv)

		// 1 where the block changed enough since last frame, else 0
		const motion = step(uThreshold, length(curr.rgb.sub(prev.rgb)))

		// prev alpha holds the motion history; let it fade out
		const history = max(motion, prev.a.mul(uPersistence))

		// Appear faster than fading out, so brief movements still register
		const rising = step(prev.a, history)
		const historyBlend = mix(uBlend, uBlend.mul(3).min(1), rising)

		return vec4(
			mix(prev.rgb, curr.rgb, uBlend),
			mix(prev.a, history, historyBlend)
		)
	})()

	const quad = new QuadMesh(motionMaterial)

	useTask((delta) => {
		uBlend.value = smoothing > 0 ? 1 - Math.exp(-delta / smoothing) : 1
		uPrevFrame.value = readTarget.texture

		const currentTarget = renderer.getRenderTarget()
		renderer.setRenderTarget(writeTarget)
		quad.render(renderer)
		renderer.setRenderTarget(currentTarget)

		uLatestFrame.value = writeTarget.texture
		;[readTarget, writeTarget] = [writeTarget, readTarget]
	})

	// Visible material: webcam where there's motion, material colour elsewhere.
	const material = new MeshStandardNodeMaterial()
	material.colorNode = Fn(() => {
		const fromCenter = coverage
			? uv()
					.sub(0.5)
					.div(vec2(...coverage))
			: uv().sub(0.5)
		const frame = uLatestFrame.sample(fromCenter.add(0.5))
		const amount = frame.a.mul(uStrength)

		if (!coverage) return mix(materialColor, frame.rgb, amount)

		const edge = max(fromCenter.x.abs(), fromCenter.y.abs())
		const fade = smoothstep(0.3, 0.5, edge).oneMinus()
		return mix(materialColor, frame.rgb, amount.mul(fade))
	})()

	$effect(() => {
		return () => {
			readTarget.dispose()
			writeTarget.dispose()
			motionMaterial.dispose()
			material.dispose()
		}
	})

	return material
}
