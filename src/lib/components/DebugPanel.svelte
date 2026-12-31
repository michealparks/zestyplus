<script lang="ts">
	import type { Component } from 'svelte'
	import { PersistedState } from 'runed'
	import AudioAnalyserDebug from './AudioAnalyserDebug.svelte'
	import CountdownDebug from './CountdownDebug.svelte'

	// One panel for all debug tools. Each section collapses to its header, and
	// a collapsed section is unmounted so it stops updating.
	const sections: { id: string; title: string; content: Component }[] = [
		{ id: 'countdown', title: 'Countdown', content: CountdownDebug },
		{ id: 'analyser', title: 'Analyser', content: AudioAnalyserDebug },
	]

	const open = new PersistedState<Record<string, boolean>>(
		'debug-sections-open',
		{}
	)

	const isOpen = (id: string) => open.current[id] ?? true
	const toggle = (id: string) => {
		open.current = { ...open.current, [id]: !isOpen(id) }
	}
</script>

<div
	class="fixed top-2 right-2 z-100 flex max-h-[calc(100dvh-1rem)] w-75 flex-col overflow-y-auto overscroll-contain bg-black/80 text-xs text-[#f3f3f3] backdrop-blur-sm"
>
	{#each sections as { id, title, content: Content } (id)}
		<section class="border-b border-white/10 last:border-b-0">
			<h2 class="sticky top-0 z-10 bg-black/90">
				<button
					type="button"
					class="flex w-full items-center justify-between px-3 py-2 text-left text-sm font-semibold hover:bg-white/5"
					aria-expanded={isOpen(id)}
					onclick={() => toggle(id)}
				>
					{title}
					<span
						class={[
							'text-[0.6rem] opacity-60 transition-transform',
							{ '-rotate-90': !isOpen(id) },
						]}
						aria-hidden="true"
					>
						▼
					</span>
				</button>
			</h2>

			{#if isOpen(id)}
				<div class="px-3 pt-1 pb-3">
					<Content />
				</div>
			{/if}
		</section>
	{/each}
</div>
