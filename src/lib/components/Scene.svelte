<script lang="ts">
	import { onMount, tick, type Snippet } from 'svelte'
	import { afterNavigate } from '$app/navigation'
	import { useThrelte } from '@threlte/core/webgpu'
	import { Suspense } from '@threlte/extras/webgpu'
	import { revealScene } from '#lib/hooks/curtain.svelte.js'
	import { providePostProcessing } from '#lib/hooks/postprocessing.svelte.js'

	let { children }: { children: Snippet } = $props()

	const { renderer, scene, camera } = useThrelte()

	// Every route renders through one shared pipeline.
	providePostProcessing()

	// Routes suspend while loading (e.g. `suspend(useGltf(...))`). The
	// Suspense stays mounted across routes, so track it here rather than
	// waiting on `onload`, which won't fire for a route that never suspends.
	let suspended = false
	let waiting: (() => void)[] = []

	const onsuspend = () => {
		suspended = true
	}
	const onload = () => {
		suspended = false
		for (const resolve of waiting) resolve()
		waiting = []
	}

	const whenLoaded = () =>
		suspended
			? new Promise<void>((resolve) => waiting.push(resolve))
			: Promise.resolve()
	const delay = (ms: number) =>
		new Promise<void>((resolve) => setTimeout(resolve, ms))
	const nextFrame = () =>
		new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))

	let generation = 0

	// Wait for the route to load, compile its shaders up front so the first
	// frames don't hitch, let a couple of frames render under the curtain,
	// then lift it.
	const reveal = async () => {
		const id = ++generation

		// Let the new route's suspends register.
		await tick()
		// Don't stay black forever if something never settles.
		await Promise.race([whenLoaded(), delay(10_000)])
		// Let the loaded content mount into the scene.
		await tick()

		try {
			await renderer.compileAsync(scene, camera.current)
		} catch (error) {
			console.warn('Scene precompile failed; revealing anyway.', error)
		}

		await nextFrame()
		await nextFrame()

		// A newer navigation has taken over.
		if (id !== generation) return
		revealScene()
	}

	// The Canvas mounts this only once the renderer is ready, after SvelteKit
	// has run its initial afterNavigate callbacks, so also run on mount. The
	// generation check makes a doubled first run harmless.
	onMount(reveal)
	afterNavigate(reveal)
</script>

<Suspense
	{onsuspend}
	{onload}
>
	{@render children()}
</Suspense>
