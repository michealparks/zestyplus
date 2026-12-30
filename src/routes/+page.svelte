<script lang="ts">
	import { goto } from '$app/navigation'
	import { resolve } from '$app/paths'
	import type { RouteId } from '$app/types'
	import { pages } from '#lib/hooks/pages.svelte.js'

	let status = $state<'idle' | 'asking' | 'denied' | 'unsupported'>('idle')

	/**
	 * Ask for the mic and camera up front, then let them go: the visualizers
	 * open their own streams, and the browser remembers the permission. The
	 * camera is optional, so with no camera (or a refused one) we settle for
	 * the mic alone.
	 */
	const requestAccess = async () => {
		const media = navigator.mediaDevices
		let stream: MediaStream
		try {
			stream = await media.getUserMedia({ audio: true, video: true })
		} catch {
			stream = await media.getUserMedia({ audio: true })
		}
		for (const track of stream.getTracks()) track.stop()
	}

	const getZesty = async () => {
		if (status === 'asking') return

		if (!navigator.mediaDevices?.getUserMedia) {
			status = 'unsupported'
			return
		}

		status = 'asking'
		try {
			await requestAccess()
		} catch {
			// Without the mic there's nothing to visualize.
			status = 'denied'
			return
		}

		const page = pages[Math.floor(Math.random() * pages.length)] ?? 'lines'
		await goto(resolve(`/is/${page}` as RouteId))
	}
</script>

<div
	class="absolute top-0 left-0 flex h-screen w-screen flex-col items-center justify-center gap-4 p-4"
	style="
		background-image: radial-gradient(at 100% 0%,hsla(135,34%,70%,.14) 0px,transparent 50%),radial-gradient(at 85% 100%,hsla(31,83%,50%,.14) 0px,transparent 50%);
		background-attachment: fixed;
    background-position: center;
    background-repeat: no-repeat;
    background-size: cover;
	"
>
	<div class="relative w-3/4 sm:w-[40%]">
		<img
			alt=""
			src="/boom.png"
			class="absolute bottom-0 left-1/2 -translate-x-1/2"
			width="370"
		/>
		<img
			alt=""
			src="/zesty.png"
			class="relative"
		/>
		<img
			alt=""
			class="absolute right-0 bottom-0 -mr-4 w-[40%]"
			src="/plus.png"
		/>
	</div>

	<div
		class="flex flex-col gap-4 px-12 py-4 text-xs text-white opacity-80 sm:flex-row sm:gap-12 md:text-sm"
	>
		<div class="flex items-center gap-2">
			<img
				width="50"
				alt=""
				src="/explode.png"
			/>
			<p class="w-36">
				zesty.plus is a <br /><strong class="text-primary-500">
					music visualizer
				</strong>
			</p>
		</div>

		<div class="flex items-center gap-2">
			<img
				width="50"
				alt=""
				src="/mic.png"
			/>
			<p class="w-44">
				it will request <strong class="text-tertiary-500">
					microphone & camera access
				</strong>
			</p>
		</div>

		<div class="flex items-center gap-2">
			<img
				width="50"
				alt=""
				src="/shh.png"
			/>
			<p class="w-32">
				all data stays on <strong class="text-success-500">your machine</strong>
			</p>
		</div>
	</div>

	<div class="flex gap-2">
		<button
			type="button"
			class="btn preset-outlined-primary-500 text-primary-500 flex items-center gap-1 bg-linear-to-br"
			disabled={status === 'asking'}
			onclick={getZesty}
		>
			<span class="text-xs">
				{status === 'asking' ? 'waiting for access…' : 'get zesty'}
			</span> 🤌
		</button>
		<a
			class="btn preset-outlined-primary-500 text-primary-500 flex items-center gap-1 bg-linear-to-br"
			href={resolve('/about')}
		>
			<span class="text-xs">what the zest?</span> 🧐
		</a>
	</div>

	{#if status === 'denied'}
		<p
			class="max-w-sm text-center text-xs text-white opacity-80"
			role="alert"
		>
			zesty needs your <strong class="text-tertiary-500">microphone</strong> to hear
			the music. allow it in your browser's site settings, then try again.
		</p>
	{:else if status === 'unsupported'}
		<p
			class="max-w-sm text-center text-xs text-white opacity-80"
			role="alert"
		>
			this browser can't share a microphone with web pages. try a recent chrome,
			firefox or safari.
		</p>
	{/if}
</div>
