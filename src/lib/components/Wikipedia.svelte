<script lang="ts">
	import { cubicOut } from 'svelte/easing'
	import { prefersReducedMotion } from 'svelte/motion'
	import { fade, type TransitionConfig } from 'svelte/transition'
	import { useCountdown } from '#lib/hooks/useCountdown.svelte.js'
	import { provideWikipedia } from '#lib/hooks/wikipedia.svelte.js'
	import { splitSentences } from '#lib/sentences.js'

	const GAP_MS = 3000
	/** Long enough to read a blurb and talk about it. */
	const HOLD_MS = 60_000
	const FIRST_SENTENCE_MS = 900
	const SENTENCE_STAGGER_MS = 1800

	const countdown = useCountdown()
	const wikipedia = provideWikipedia()

	let event = $state.raw<{ date: string; sentences: string[] }>()

	$effect(() => {
		let id = 0

		const setEvent = () => {
			event = undefined

			id = window.setTimeout(() => {
				const r = (Math.random() * wikipedia.current.length) | 0
				const item = wikipedia.current[r]
				// Nothing loaded yet: try again shortly.
				let hold = 0

				if (item) {
					const sentences = splitSentences(item.description)
					event = { date: item.date, sentences }

					// Give the last sentence as much reading time as a lone one
					hold = HOLD_MS + (sentences.length - 1) * SENTENCE_STAGGER_MS
				}

				id = window.setTimeout(setEvent, hold)
			}, GAP_MS)
		}

		setEvent()

		return () => clearTimeout(id)
	})

	/** Comes into focus while fading in, without moving. */
	const focusIn = (_node: Element, { delay = 0 } = {}): TransitionConfig => {
		const still = prefersReducedMotion.current

		return {
			delay,
			duration: 1800,
			easing: cubicOut,
			css: (t, u) =>
				still ? `opacity: ${t}` : `opacity: ${t}; filter: blur(${u * 8}px)`,
		}
	}
</script>

{#if event && countdown.displayState === 'idle'}
	<div
		out:fade={{ duration: 800 }}
		class="absolute top-0 left-0 z-10 flex w-3/4 max-w-xl flex-col gap-2 p-4 text-white"
	>
		<p
			in:focusIn|global
			class="text-2xl leading-none font-light tracking-[0.12em] whitespace-nowrap uppercase"
		>
			{event.date}
		</p>

		{#each event.sentences as sentence, index (index)}
			<p
				in:focusIn|global={{
					delay: FIRST_SENTENCE_MS + index * SENTENCE_STAGGER_MS,
				}}
				class="text-sm leading-relaxed text-pretty text-white/80"
			>
				{sentence}
			</p>
		{/each}
	</div>
{/if}
