import { CanvasTexture, LinearFilter, SRGBColorSpace } from 'three/webgpu'

/** Digits 0 to 9 in the sheet, laid out in reading order. */
export const NUMBER_COLUMNS = 4
export const NUMBER_ROWS = 3

const font = (size: number, weight = 800) =>
	`${weight} ${size}px Futura, "Avenir Next", "Trebuchet MS", sans-serif`

const draw = (
	width: number,
	height: number,
	paint: (context: CanvasRenderingContext2D) => void
) => {
	const canvas = document.createElement('canvas')
	canvas.width = width
	canvas.height = height

	const context = canvas.getContext('2d')
	if (context) {
		context.textAlign = 'center'
		context.textBaseline = 'middle'
		paint(context)
	}

	const texture = new CanvasTexture(canvas)
	// No mipmaps: jumps between numbers would show up as seams
	texture.generateMipmaps = false
	texture.minFilter = LinearFilter
	texture.colorSpace = SRGBColorSpace
	return texture
}

/** White digits on black, one per cell. */
const createNumbers = () => {
	const cell = 256
	return draw(cell * NUMBER_COLUMNS, cell * NUMBER_ROWS, (context) => {
		context.fillStyle = 'black'
		context.fillRect(0, 0, cell * NUMBER_COLUMNS, cell * NUMBER_ROWS)
		context.fillStyle = 'white'
		for (let i = 0; i < 10; i += 1) {
			context.font = font(230)
			context.fillText(
				String(i),
				((i % NUMBER_COLUMNS) + 0.5) * cell,
				(Math.floor(i / NUMBER_COLUMNS) + 0.53) * cell,
				cell * 0.92
			)
		}
	})
}

const createStandBy = () =>
	draw(640, 480, (context) => {
		context.fillStyle = '#12605f'
		context.fillRect(0, 0, 640, 480)

		// Sunburst
		context.fillStyle = '#1b7a75'
		for (let i = 0; i < 16; i += 1) {
			const angle = (i / 16) * Math.PI * 2
			context.beginPath()
			context.moveTo(320, 240)
			context.arc(320, 240, 460, angle, angle + Math.PI / 16)
			context.fill()
		}

		const rings: [radius: number, color: string][] = [
			[205, '#f3e3bd'],
			[186, '#e4572e'],
			[160, '#f3a712'],
			[134, '#f3e3bd'],
		]
		for (const [radius, color] of rings) {
			context.fillStyle = color
			context.beginPath()
			context.arc(320, 240, radius, 0, Math.PI * 2)
			context.fill()
		}

		context.fillStyle = '#1d1a2b'
		context.fillRect(40, 178, 560, 124)
		context.strokeStyle = '#f3e3bd'
		context.lineWidth = 6
		context.strokeRect(50, 188, 540, 104)
		context.fillStyle = '#f3e3bd'
		context.font = font(58)
		context.fillText('PLEASE STAND BY', 320, 243, 510)
	})

/** Gold lettering on black, for fireworks to be added behind. */
const createNewYear = () => {
	const now = new Date()
	// The year being rung in; still this one through January
	const year = now.getFullYear() + (now.getMonth() === 0 ? 0 : 1)

	return draw(640, 480, (context) => {
		context.fillStyle = 'black'
		context.fillRect(0, 0, 640, 480)
		context.fillStyle = '#ffd36b'
		context.font = font(74)
		context.fillText('HAPPY', 320, 100, 560)
		context.fillText('NEW YEAR', 320, 185, 560)
		context.fillStyle = '#ff5fa2'
		context.font = font(190)
		context.fillText(String(year), 320, 335, 560)
	})
}

/** Hand-drawn pictures and lettering for the channels that need them. */
export const createCards = () => {
	const cards = {
		numbers: createNumbers(),
		standBy: createStandBy(),
		newYear: createNewYear(),
	}

	const dispose = () => {
		for (const card of Object.values(cards)) card.dispose()
	}

	return { ...cards, dispose }
}

export type Cards = ReturnType<typeof createCards>
