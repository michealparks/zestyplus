<script lang="ts">
	import '../app.css'

	import {
		Keybindings,
		provideKeybinding,
		useKeybinding,
	} from '#lib/hooks/keybindings.svelte.js'
	import { provideDocumentTitle } from '#lib/hooks/title.svelte.js'
	import { provideCountdown } from '#lib/hooks/useCountdown.svelte.js'
	import { provideSettings } from '#lib/hooks/useSettings.svelte.js'
	import { provideFullscreenWakeLock } from '#lib/hooks/wakeLock.svelte.js'
	import { provideSpotify } from '#lib/api/spotify/auth.svelte.js'

	let { children } = $props()

	provideKeybinding()
	provideSettings()
	provideCountdown()
	provideDocumentTitle()
	provideFullscreenWakeLock()
	// Lives at the root because Spotify's OAuth callback lands on `/`.
	provideSpotify()

	useKeybinding(Keybindings.Fullscreen, () => {
		if (document.fullscreenElement) {
			document.exitFullscreen()
		} else {
			document.body.requestFullscreen()
		}
	})
</script>

{@render children()}
