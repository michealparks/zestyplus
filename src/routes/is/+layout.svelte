<script lang="ts">
	import { Canvas } from '@threlte/core/webgpu'
	import { World } from '@threlte/rapier'

	import {
		useMidnightFinale,
		useSchedulePageCycle,
	} from '#lib/hooks/pages.svelte.js'
	import { provideTrack } from '#lib/hooks/track.svelte.js'
	import { provideAnalyser } from '#lib/analyser.svelte.js'

	import Scene from '#lib/components/Scene.svelte'
	import PageTransition from '#lib/components/PageTransition.svelte'
	import Settings from '#lib/components/Settings.svelte'
	import TrackInfo from '#lib/components/TrackInfo.svelte'
	import Countdown from '#lib/components/Countdown.svelte'
	import PlaylistQR from '#lib/components/PlaylistQR.svelte'
	import Costco from '#lib/components/Costco.svelte'
	import PageSelector from '#lib/components/PageSelector.svelte'
	import Wikipedia from '#lib/components/Wikipedia.svelte'
	import DebugPanel from '#lib/components/DebugPanel.svelte'
	import {
		Keybindings,
		triggerKeybinding,
	} from '#lib/hooks/keybindings.svelte.js'
	import { useSettings } from '#lib/hooks/useSettings.svelte.js'
	import {
		curtain,
		curtainFadeInMs,
		curtainFadeOutMs,
	} from '#lib/hooks/curtain.svelte.js'

	let { children } = $props()

	const { showDebug, showQR, showCostco, showWikipedia } = useSettings()

	provideTrack()
	provideAnalyser()
	useSchedulePageCycle()
	useMidnightFinale()
</script>

<div
	class="absolute top-0 left-0 h-dvh w-dvw select-none"
	role="presentation"
	ondblclick={() => triggerKeybinding(Keybindings.Fullscreen)}
>
	<Canvas
		dpr={[1, 1.5]}
		renderMode="always"
	>
		<World gravity={[0, -1, 0]}>
			<Scene>
				{@render children()}
			</Scene>
		</World>
	</Canvas>
</div>

<!-- Fades the scene (not the UI over it) between routes. -->
<div
	class="pointer-events-none absolute top-0 left-0 h-dvh w-dvw bg-black transition-opacity"
	style:opacity={curtain.covered ? 1 : 0}
	style:transition-duration="{curtain.covered
		? curtainFadeOutMs
		: curtainFadeInMs}ms"
></div>

{#if showDebug.current}
	<DebugPanel />
{/if}

<PageTransition />
<PageSelector />
<Settings />
<TrackInfo />
<Countdown />

{#if showQR.current}
	<PlaylistQR />
{/if}

{#if showWikipedia.current}
	<Wikipedia />
{/if}

{#if showCostco.current}
	<Costco />
{/if}
