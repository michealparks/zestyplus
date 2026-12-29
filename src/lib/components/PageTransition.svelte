<script lang="ts">
	import { onNavigate } from '$app/navigation'
	import { Keybindings, useKeybinding } from '#lib/hooks/keybindings.svelte.js'
	import { transitionPage } from '#lib/hooks/pages.svelte.js'
	import { coverScene, revealScene } from '#lib/hooks/curtain.svelte.js'

	// Fade the current scene out before the route changes; the scene fades
	// back in once the new route has loaded and rendered (see Scene.svelte).
	onNavigate((navigation) => {
		if (navigation.to?.url.pathname === navigation.from?.url.pathname) return
		// If the navigation fails after the curtain drops, don't leave the
		// old scene blacked out.
		navigation.complete.catch(revealScene)
		return coverScene()
	})

	useKeybinding(Keybindings.PreviousPage, () => transitionPage(-1))
	useKeybinding(Keybindings.NextPage, () => transitionPage(+1))
</script>
