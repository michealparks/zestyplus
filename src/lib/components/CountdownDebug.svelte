<script lang="ts">
	import { useCountdown } from '#lib/hooks/useCountdown.svelte.js'

	const countdown = useCountdown()

	// The countdown itself rests while midnight is far off, so keep time here
	let now = $state(Date.now())
	const untilMidnight = $derived((countdown.targetTime - now) / 1000)

	$effect(() => {
		const id = setInterval(() => (now = Date.now()), 200)
		return () => clearInterval(id)
	})

	/** Moments worth checking, by seconds until midnight. */
	const moments = [
		{ label: 'Clock appears', seconds: 30 * 60 },
		{ label: 'Just before the TVs', seconds: 65 },
		{ label: 'Last minute, on the TVs', seconds: 60 },
		{ label: 'Every TV joins', seconds: 18 },
		{ label: 'Final ten', seconds: 12 },
		{ label: 'Midnight', seconds: 3 },
		{ label: 'Party, mixed channels', seconds: -23 },
		{ label: 'Party ends', seconds: -115 },
	]

	const format = (totalSeconds: number) => {
		const seconds = Math.abs(Math.trunc(totalSeconds))
		const pad = (n: number) => String(n).padStart(2, '0')
		const days = Math.floor(seconds / 86_400)
		const hours = Math.floor(seconds / 3600) % 24
		const minutes = Math.floor(seconds / 60) % 60
		const sign = totalSeconds < 0 ? '+' : '-'
		const long = days || hours ? `${days}d ${pad(hours)}:` : ''
		return `${sign}${long}${long ? pad(minutes) : minutes}:${pad(seconds % 60)}`
	}
</script>

<div
	class="fixed top-2 left-2 z-100 w-64 bg-black/80 p-4 text-xs text-[#f3f3f3] backdrop-blur-sm"
>
	<h2 class="mb-2 text-sm font-semibold">Countdown Debug</h2>

	<dl class="mb-3 grid grid-cols-2 gap-y-1 tabular-nums">
		<dt class="opacity-80">state</dt>
		<dd class="text-right">{countdown.displayState}</dd>
		<dt class="opacity-80">midnight</dt>
		<dd class="text-right">{format(untilMidnight)}</dd>
		<dt class="opacity-80">clock</dt>
		<dd class={['text-right', { 'text-amber-300': countdown.pretend }]}>
			{countdown.pretend ? 'pretend' : 'real'}
		</dd>
	</dl>

	<div class="flex flex-col gap-1">
		{#each moments as { label, seconds } (seconds)}
			<button
				type="button"
				class="flex justify-between rounded-sm bg-white/10 px-2 py-1 hover:bg-white/20"
				onclick={() => countdown.jumpTo(seconds)}
			>
				<span>{label}</span>
				<span class="tabular-nums opacity-60">{format(seconds)}</span>
			</button>
		{/each}

		<button
			type="button"
			class="mt-2 rounded-sm bg-emerald-400/20 px-2 py-1 hover:bg-emerald-400/30 disabled:opacity-40"
			disabled={!countdown.pretend}
			onclick={() => countdown.useRealTime()}
		>
			Back to real time
		</button>
	</div>
</div>
