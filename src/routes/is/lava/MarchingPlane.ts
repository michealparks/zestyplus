import { Color, Group } from 'three'
import type { MarchingPlaneAxis } from './types'

export class MarchingPlane extends Group {
	constructor(
		public axis: MarchingPlaneAxis = 'x',
		public strength = 0.5,
		public subtract = 12,
		/** Blends with nearby balls; match the floor to hide the plane in it. */
		public color = new Color(0, 0, 0)
	) {
		super()
	}
}
