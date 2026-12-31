import { describe, expect, it } from 'vitest'
import { cutPoints, nextCut } from './pageCuts'

const s = 1000

describe('cutPoints', () => {
	it('switches 30s in and at 60% for a typical song', () => {
		expect(cutPoints(200 * s)).toEqual([30 * s, 120 * s])
	})

	it('switches once for songs under 50s', () => {
		expect(cutPoints(45 * s)).toEqual([27 * s])
		expect(cutPoints(20 * s)).toEqual([12 * s])
	})

	it('drops the 60% switch when it would follow the first too closely', () => {
		// 60% of 80s is 48s, only 18s after the first switch.
		expect(cutPoints(80 * s)).toEqual([30 * s])
		expect(cutPoints(100 * s)).toEqual([30 * s, 60 * s])
	})

	it('keeps the usual two switches for a song of exactly 5 minutes', () => {
		expect(cutPoints(300 * s)).toEqual([30 * s, 180 * s])
	})

	it('switches every 3 minutes for songs over 5 minutes', () => {
		expect(cutPoints(301 * s)).toEqual([30 * s, 210 * s])
		expect(cutPoints(420 * s)).toEqual([30 * s, 210 * s, 390 * s])
	})
})

describe('nextCut', () => {
	const start = 1_000_000

	it('picks the next switch still to come', () => {
		expect(nextCut(200 * s, start, 0, start + 10 * s)).toBe(start + 30 * s)
		expect(nextCut(200 * s, start, 0, start + 40 * s)).toBe(start + 120 * s)
	})

	it('skips a switch too soon after a manual change', () => {
		expect(nextCut(200 * s, start, start + 20 * s, start + 20 * s)).toBe(
			start + 120 * s
		)
	})

	it('has nothing left once past the last switch', () => {
		expect(nextCut(200 * s, start, 0, start + 150 * s)).toBeUndefined()
	})
})
