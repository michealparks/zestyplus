import {
	ClampToEdgeWrapping,
	DataTexture,
	LinearFilter,
	NearestFilter,
	RedFormat,
	UnsignedByteType,
} from 'three/webgpu'

export const WAVE_POINTS = 256
export const BAR_COUNT = 12

const createRow = (
	width: number,
	filter: typeof LinearFilter | typeof NearestFilter
) => {
	const data = new Uint8Array(width)
	const texture = new DataTexture(data, width, 1, RedFormat, UnsignedByteType)
	texture.minFilter = filter
	texture.magFilter = filter
	texture.wrapS = ClampToEdgeWrapping
	texture.needsUpdate = true
	return { data, texture }
}

interface Source {
	current: AnalyserNode | undefined
	sampleHz: (hz: number, smooth?: boolean) => number
}

/** Uploads the live waveform and spectrum as textures the channels can draw. */
export const createSignals = () => {
	const wave = createRow(WAVE_POINTS, LinearFilter)
	const bars = createRow(BAR_COUNT, NearestFilter)
	wave.data.fill(128)

	let samples = new Float32Array()
	let peak = 0.05

	const update = (analyser: Source, delta: number) => {
		const node = analyser.current
		if (!node) return

		if (samples.length !== node.fftSize) {
			samples = new Float32Array(node.fftSize)
		}
		node.getFloatTimeDomainData(samples)

		// Follow the loudest recent sample so quiet mics still fill the screen
		let loudest = 0
		for (const sample of samples) loudest = Math.max(loudest, Math.abs(sample))
		peak = Math.max(loudest, peak * Math.exp(-delta * 0.8), 0.02)

		// Start on a rising zero crossing so the trace holds still
		const step = 2
		const room = samples.length - WAVE_POINTS * step
		let start = 0
		for (let i = 1; i < room; i += 1) {
			if (samples[i - 1] <= 0 && samples[i] > 0) {
				start = i
				break
			}
		}

		for (let i = 0; i < WAVE_POINTS; i += 1) {
			const value = samples[start + i * step] / peak
			wave.data[i] = Math.round((value * 0.5 + 0.5) * 255)
		}
		wave.texture.needsUpdate = true

		for (let i = 0; i < BAR_COUNT; i += 1) {
			const hz = 45 * Math.pow(12_000 / 45, (i + 0.5) / BAR_COUNT)
			bars.data[i] = Math.round(analyser.sampleHz(hz) * 255)
		}
		bars.texture.needsUpdate = true
	}

	const dispose = () => {
		wave.texture.dispose()
		bars.texture.dispose()
	}

	return { wave: wave.texture, bars: bars.texture, update, dispose }
}

export type Signals = ReturnType<typeof createSignals>
