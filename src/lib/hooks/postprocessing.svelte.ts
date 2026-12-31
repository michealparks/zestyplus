import { getContext, setContext, untrack } from 'svelte'
import { fromStore } from 'svelte/store'
import type { Camera, Scene } from 'three'
import { RenderPipeline, type PassNode } from 'three/webgpu'
import {
	Fn,
	float,
	floor,
	fract,
	luminance,
	mix,
	pass,
	rand,
	renderOutput,
	saturation,
	screenUV,
	time,
	uniform,
	vec2,
	vec4,
} from 'three/tsl'
import type Node from 'three/src/nodes/core/Node.js'
import { useTask, useThrelte } from '@threlte/core/webgpu'

interface Disposable {
	dispose(): void
}

export interface PostProcessingInput {
	scene: Scene
	camera: Camera
	/**
	 * A multisampled pass of the whole scene from the current camera, shared
	 * by every route. Use it rather than making a new pass when the default
	 * render is all that's needed underneath an effect. Its colour is fine to
	 * use, but its depth can't be sampled, since it's multisampled: effects that
	 * read depth need their own `pass(scene, camera)`. Don't dispose it.
	 */
	scenePass: PassNode
}

export interface PostProcessingOutput {
	/** The route's image in linear light, before tone mapping. */
	output: Node
	/** Passes and nodes made for this output, disposed when it's replaced. */
	dispose?: Disposable[]
}

export type PostProcessingBuilder = (
	input: PostProcessingInput
) => PostProcessingOutput

/** Per-route adjustments to the shared finish. */
export interface PostProcessingOptions {
	/** Scales the film grain: 0 turns it off, 1 is the default strength. */
	grain?: number
}

interface Context {
	register: (builder: PostProcessingBuilder) => () => void
	setOptions: (options: PostProcessingOptions) => () => void
}

const key = Symbol('postprocessing')

// ---- Shared finish ----
// Applied to every route's output. The grade works in linear light before
// tone mapping, so it treats bright HDR highlights like the midtones; the
// grain goes on last, in screen colour.

/** Contrast around mid-grey: 1 leaves it unchanged. */
const contrast = uniform(1.05)
/** 1 leaves colours unchanged; above 1 makes them richer. */
const saturationAmount = uniform(1.08)
/** Linear mid-grey, the pivot that contrast turns around. */
const midGrey = float(0.18)

/** How much the grain moves each pixel's brightness, at full strength. */
const grainAmount = 0.04
/** Grain changes this many times a second, like film, rather than every frame. */
const grainFps = 24
const grainStrength = uniform(grainAmount)

/**
 * Fine monochrome grain, in screen colour so it looks the same whatever the
 * tone mapping. Strongest in the midtones as on film, lighter in the deepest
 * shadows and brightest highlights.
 */
const addGrain = (color: Node) =>
	Fn(() => {
		const rgba = color as Node<'vec4'>
		const seed = floor(time.mul(grainFps))
		const noise = rand(screenUV.add(fract(seed.mul(vec2(0.1373, 0.2919)))))
		const light = luminance(rgba.rgb)
		const midtones = mix(0.35, 1, light.mul(light.oneMinus()).mul(4))
		const grain = noise.sub(0.5).mul(grainStrength).mul(midtones)
		// Kept within alpha, which the canvas output is premultiplied by.
		return vec4(rgba.rgb.add(grain).clamp(0, rgba.a), rgba.a)
	})()

const grade = (color: Node) => {
	const linear = (color as Node<'vec4'>).rgb.max(0)
	const contrasted = linear.div(midGrey).pow(contrast).mul(midGrey)
	return vec4(
		saturation(contrasted, saturationAmount),
		(color as Node<'vec4'>).a
	)
}

/**
 * Renders every route through one pipeline: the route's own effect if it has
 * one (see `usePostProcessing`), otherwise the shared scene pass, then the
 * shared finish: grade, tone mapping, colour space, dithering and grain. Tone
 * mapping follows the renderer's setting, so a route can still pick its own
 * through Threlte's `toneMapping` store.
 *
 * Call once, inside the Canvas, above every route.
 */
export const providePostProcessing = () => {
	const { renderer, scene, camera, autoRender, renderStage } = useThrelte()
	const activeCamera = fromStore(camera)

	const pipeline = new RenderPipeline(renderer)
	// The finish below converts to screen colour itself, so grain can go on
	// after tone mapping. `renderOutput` with no arguments still follows the
	// renderer's tone mapping, colour space and dithering.
	pipeline.outputColorTransform = false
	const scenePass = pass(scene, camera.current, { samples: 4 })

	let builders = $state.raw<PostProcessingBuilder[]>([])
	let optionSets = $state.raw<PostProcessingOptions[]>([])

	$effect(() => {
		const options = optionSets.at(-1)
		grainStrength.value = grainAmount * (options?.grain ?? 1)
	})

	// The pipeline renders every frame instead of Threlte. Dithering breaks
	// up the banding 8-bit output leaves in dark gradients and fog.
	$effect(() => {
		const dithering = renderer.dithering
		autoRender.set(false)
		renderer.dithering = true
		return () => {
			autoRender.set(true)
			renderer.dithering = dithering
		}
	})

	$effect(() => {
		// Routes register on mount and unregister on unmount, in whatever
		// order Svelte runs them, so the newest registration wins.
		const builder = builders.at(-1)
		const current = activeCamera.current
		scenePass.camera = current

		const built: PostProcessingOutput = builder
			? untrack(() => builder({ scene, camera: current, scenePass }))
			: { output: scenePass.getTextureNode() }

		pipeline.outputNode = addGrain(renderOutput(grade(built.output)))
		pipeline.needsUpdate = true

		return () => {
			for (const item of built.dispose ?? []) item.dispose()
		}
	})

	useTask(() => pipeline.render(), { stage: renderStage })

	$effect(() => () => {
		pipeline.dispose()
		scenePass.dispose()
	})

	// Called from routes' effects: read the lists untracked, or the route's
	// effect would depend on the list it changes and re-run forever.
	setContext<Context>(key, {
		setOptions(options) {
			optionSets = [...untrack(() => optionSets), options]
			return () => {
				optionSets = untrack(() => optionSets).filter(
					(other) => other !== options
				)
			}
		},
		register(builder) {
			builders = [...untrack(() => builders), builder]
			return () => {
				builders = untrack(() => builders).filter((other) => other !== builder)
			}
		},
	})
}

/**
 * Gives the calling route its own post-processing while it's mounted. The
 * builder runs again whenever the camera changes; anything it lists in
 * `dispose` is disposed when its output is replaced or the route leaves.
 * Return the image in linear light: the shared finish is added after it.
 */
export const usePostProcessing = (builder: PostProcessingBuilder) => {
	const context = getContext<Context>(key)
	$effect(() => context.register(builder))
}

/** Adjusts the shared finish (see `PostProcessingOptions`) while the calling route is mounted. */
export const usePostProcessingOptions = (options: PostProcessingOptions) => {
	const context = getContext<Context>(key)
	$effect(() => context.setOptions(options))
}
