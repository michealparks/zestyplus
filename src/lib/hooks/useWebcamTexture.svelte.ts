import { getContext, setContext } from 'svelte'
import { VideoTexture, LinearFilter, SRGBColorSpace } from 'three/webgpu'

const key = Symbol('webcam-texture-context')

interface Context {
	state: 'idle' | 'requesting' | 'streaming' | 'failed'

	video: HTMLVideoElement
	texture: VideoTexture
}

export const provideWebcamTexture = () => {
	let webcamState = $state<Context['state']>('idle')

	const video = document.createElement('video')
	video.autoplay = true
	video.playsInline = true

	const texture = new VideoTexture(video)
	texture.minFilter = LinearFilter
	texture.magFilter = LinearFilter
	texture.colorSpace = SRGBColorSpace

	let disposed = false

	const stopStream = (stream: MediaStream) => {
		stream.getTracks().forEach((track) => track.stop())
	}

	const requestAccess = async () => {
		try {
			webcamState = 'requesting'

			const stream = await navigator.mediaDevices.getUserMedia({ video: true })

			// The page was left while waiting for permission
			if (disposed) {
				stopStream(stream)
				return
			}

			video.srcObject = stream

			// Wait for video to load
			await new Promise((resolve) => (video.onloadedmetadata = resolve))

			webcamState = 'streaming'
		} catch (error) {
			console.error('Webcam stream failed to start:', error)
			webcamState = 'failed'
			return
		}
	}

	$effect(() => {
		requestAccess()

		return () => {
			disposed = true

			const stream = video.srcObject as MediaStream | null

			if (stream) {
				stopStream(stream)
				video.srcObject = null
				video.removeAttribute('src')
			}

			texture.dispose()
		}
	})

	const context: Context = {
		video,
		texture,
		get state() {
			return webcamState
		},
	}

	setContext<Context>(key, context)

	return context
}

export const useWebcamTexture = (): Context => {
	return getContext<Context>(key)
}
