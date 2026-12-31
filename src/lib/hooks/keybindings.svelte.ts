export const Keybindings = {
	CostcoMode: 'c',
	Wikipedia: 'w',
	Debug: 'd',
	QRCode: 'q',
	Settings: 's',
	TrackInfo: 't',
	Fullscreen: 'f',
	PreviousPage: 'arrowleft',
	NextPage: 'arrowright',
} as const

const keybindingCallbacks = new Map<string, () => void>()

/** Does what pressing the key would do. */
export const triggerKeybinding = (binding: string) => {
	keybindingCallbacks.get(binding)?.()
}

export const provideKeybinding = () => {
	const triggerCallbacks = (event: KeyboardEvent) => {
		triggerKeybinding(event.key.toLowerCase())
	}

	$effect(() => {
		window.addEventListener('keydown', triggerCallbacks, { passive: true })
		return () => {
			window.removeEventListener('keydown', triggerCallbacks)
		}
	})
}

export const useKeybinding = (binding: string, callback: () => void) => {
	$effect(() => {
		keybindingCallbacks.set(binding, callback)
		return () => keybindingCallbacks.delete(binding)
	})
}
