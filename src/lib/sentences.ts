const segmenter = new Intl.Segmenter('en', { granularity: 'sentence' })

// Endings that look like a full stop but usually aren't: "U.S.", "J.", "Dr."
const ABBREVIATION =
	/(?:\b[A-Z]\.|\b(?:Mr|Mrs|Ms|Dr|Prof|Gen|Col|Lt|Sgt|Capt|Sen|Rep|Gov|St|Jr|Sr|No|vs|Inc|Ltd|Co)\.)$/

export const splitSentences = (text: string): string[] => {
	const sentences: string[] = []
	let pending = ''

	for (const { segment } of segmenter.segment(text)) {
		pending += segment

		if (!ABBREVIATION.test(pending.trimEnd())) {
			sentences.push(pending.trim())
			pending = ''
		}
	}

	if (pending.trim()) sentences.push(pending.trim())

	return sentences.filter(Boolean)
}
