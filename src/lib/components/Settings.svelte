<script lang="ts">
	import { fade } from 'svelte/transition'
	import { IsIdle } from 'runed'

	import Spotify from './Spotify.svelte'
	import {
		Keybindings,
		triggerKeybinding,
		useKeybinding,
	} from '#lib/hooks/keybindings.svelte.js'

	const hotkeys = [
		{ key: '←', label: 'Previous page', binding: Keybindings.PreviousPage },
		{ key: '→', label: 'Next page', binding: Keybindings.NextPage },
		{ key: 'F', label: 'Fullscreen', binding: Keybindings.Fullscreen },
		{ key: 'C', label: 'Costco mode', binding: Keybindings.CostcoMode },
		{ key: 'W', label: 'Wikipedia', binding: Keybindings.Wikipedia },
	]

	let open = $state(false)

	const idle = new IsIdle({ timeout: 3000 })

	useKeybinding(Keybindings.Settings, () => (open = !open))
</script>

{#if !idle.current}
	<button
		class="absolute top-2 right-2 z-10 h-6 w-6 p-1"
		aria-label="Open settings"
		onclick={() => (open = !open)}
		transition:fade
	>
		<svg
			class="h-full fill-white"
			viewBox="0 0 32 32"
		>
			<path
				d="M13,16c0,1.65,1.34,3,3,3s3-1.34,3-3s-1.34-3-3-3S13,14.34,13,16z"
			/>
			<path
				d="M13,26c0,1.65,1.34,3,3,3s3-1.34,3-3s-1.34-3-3-3S13,24.34,13,26z"
			/>
			<path d="M13,6c0,1.654,1.34,3,3,3s3-1.34,3-3s-1.34-3-3-3S13,4.34,13,6z" />
		</svg>
	</button>
{/if}

{#if open}
	<button
		aria-label="Exit settings"
		class="absolute top-0 left-0 z-20 grid h-screen w-screen cursor-default bg-black/50"
		onclick={(event) => {
			if (event.target === event.currentTarget) {
				open = false
			}
		}}
	></button>
	<div
		class="pointer-events-none absolute top-0 left-0 z-20 grid h-screen w-screen place-content-center text-white"
	>
		<div
			class="card border-primary-500/40 pointer-events-auto w-80 border bg-black/85 p-4 shadow-xl backdrop-blur-md"
			style="
				background-image: radial-gradient(at 100% 0%,hsla(135,34%,70%,.14) 0px,transparent 50%),radial-gradient(at 85% 100%,hsla(31,83%,50%,.14) 0px,transparent 50%);
			"
		>
			<div class="-mt-12 mb-4 flex w-full justify-center">
				<img
					alt=""
					width="200"
					src="/zestyplus2.png"
				/>
			</div>

			<div class="flex flex-col items-center justify-center gap-4">
				<div class="flex flex-col gap-2">
					<small>Not sure what to play?</small>

					<a
						class="btn btn-sm preset-outlined-primary-500 text-primary-500 text-xs"
						href="https://open.spotify.com/playlist/4tVBE82yQc4TifaJJi1RLg?si=212a6543d58945a8"
						target="_blank"
					>
						2026 Playlist
					</a>
				</div>

				<hr class="w-full border-t border-white/15" />

				<div class="flex flex-col justify-between gap-1.5 text-xs">
					<h4 class="text-primary-500 text-sm"><strong>Keybindings</strong></h4>
					{#each hotkeys as { key, label, binding } (binding)}
						<button
							class="group flex w-full cursor-pointer items-center gap-2 text-left"
							onclick={() => triggerKeybinding(binding)}
						>
							<kbd
								class="grid h-6 w-6 place-content-center rounded-sm border border-b-2 border-white/40 bg-white/10 font-mono group-hover:bg-white/25"
							>
								{key}
							</kbd>
							<span>{label}</span>
						</button>
					{/each}
				</div>

				<hr class="w-full border-t border-white/15" />

				<Spotify />
			</div>
		</div>
	</div>
{/if}
