import { getContext, setContext } from 'svelte'

// Types for what we return
interface YearEvent {
	date: string // e.g. "January 1"
	description: string // e.g. "Something important happened…"
}

interface Context {
	current: YearEvent[]
}

const wikiUrl = (year: number) =>
	`https://en.wikipedia.org/w/api.php?action=parse&page=${year}&prop=text&format=json&formatversion=2&origin=*`

export async function fetchYearEvents(year: number): Promise<YearEvent[]> {
	const res = await fetch(wikiUrl(year))
	if (!res.ok) {
		throw new Error(`Wikipedia fetch failed: ${res.status}`)
	}

	const data = (await res.json()) as {
		parse?: { text?: string | { '*'?: string } }
	}

	// formatversion=2 → parse.text is a string
	// formatversion=1 → parse.text["*"]
	const html: string | undefined =
		typeof data?.parse?.text === 'string'
			? data.parse.text
			: data?.parse?.text?.['*']

	if (!html) return []

	return extractEventsFromHtml(html)
}

/**
 * Events for the current year, or for last year if this year's page
 * has none yet (e.g. in the first days of January).
 */
export async function fetchRecentEvents(): Promise<YearEvent[]> {
	const year = new Date().getFullYear()
	const events = await fetchYearEvents(year).catch(() => [])
	return events.length ? events : fetchYearEvents(year - 1)
}

export async function fetchRandomEvent(): Promise<YearEvent | null> {
	const events = await fetchRecentEvents()
	if (!events.length) return null
	const idx = Math.floor(Math.random() * events.length)
	return events[idx]
}

// ---------------------- CORE PARSING ----------------------

export function extractEventsFromHtml(html: string): YearEvent[] {
	const parser = new DOMParser()
	const doc = parser.parseFromString(html, 'text/html')

	const body = doc.body
	if (!body) return []

	const walker = doc.createNodeIterator(body, NodeFilter.SHOW_ELEMENT)

	let node = walker.nextNode() as Element | null
	let inEventsSection = false
	const events: YearEvent[] = []
	let currentDate = 'Unknown date'

	while (node) {
		if (node.tagName === 'H2') {
			const headingText = normalizeHeadingText(node.textContent || '')

			if (headingText.includes('events')) {
				inEventsSection = true
			} else if (inEventsSection) {
				// we hit the next H2 after Events → leave section
				inEventsSection = false
			}
		} else if (inEventsSection && node.tagName === 'LI') {
			// A bullet with a nested list is a date heading for its children,
			// e.g. "January 1" followed by several events. Only read its own
			// text: the children are visited on their own later.
			const text = hasNestedList(node)
				? cleanText(node, true)
				: cleanText(node)

			if (text) {
				const leading = extractLeadingDate(text)

				if (leading) {
					currentDate = leading.date
					if (leading.rest) {
						events.push({ date: currentDate, description: leading.rest })
					}
				} else {
					// Date-less description, inherit last date
					events.push({ date: currentDate, description: text })
				}
			}
		}

		node = walker.nextNode() as Element | null
	}

	return events
}

// ---------------------- HELPERS ----------------------

function normalizeHeadingText(text: string): string {
	return text
		.replace(/\[.*?\]/g, '') // strip [edit] etc.
		.trim()
		.toLowerCase()
}

function hasNestedList(node: Element): boolean {
	return [...node.children].some(
		(child) => child.tagName === 'UL' || child.tagName === 'OL'
	)
}

function cleanText(node: Element, withoutNestedLists = false): string {
	const clone = node.cloneNode(true) as Element

	// Strip footnote refs like [1], and inline TemplateStyles / scripts
	// whose contents would otherwise end up in textContent
	clone
		.querySelectorAll('sup.reference, style, script')
		.forEach((el) => el.remove())

	if (withoutNestedLists) {
		clone.querySelectorAll('ul, ol').forEach((el) => el.remove())
	}

	return (clone.textContent || '').replace(/\s+/g, ' ').trim()
}

const MONTH =
	'(?:January|February|March|April|May|June|July|August|September|October|November|December)'

// "October 9" or "9 October"
const DAY = `(?:${MONTH} \\d{1,2}|\\d{1,2} ${MONTH})\\b`

// A single day, or a range: "October 9–11", "January 31 – February 1"
const DATE = `${DAY}(?:\\s*[–—-]\\s*${DAY}|[–-]\\d{1,2}\\b)?`

const LEADING_DATE = new RegExp(`^(${DATE})(?:\\s*[–—:-]\\s*|\\s+|$)(.*)$`)

/**
 * If a string *starts* with a date, pull it out:
 *   "October 9"                           => { date: "October 9", rest: "" }
 *   "October 9 – Something..."            => { date: "October 9", rest: "Something..." }
 *   "9 October: Something..."             => { date: "9 October", rest: "Something..." }
 *   "January 31 – February 1 – Something" => { date: "January 31 – February 1", rest: "Something" }
 */
function extractLeadingDate(
	text: string
): { date: string; rest: string } | null {
	const m = text.match(LEADING_DATE)
	if (!m) return null

	return {
		date: m[1].trim(),
		rest: m[2].trim(),
	}
}

const key = Symbol('wikipedia-context')

export const provideWikipedia = () => {
	let current = $state<YearEvent[]>([])

	$effect(() => {
		fetchRecentEvents()
			.then((value) => {
				current = value
			})
			.catch((error) => {
				console.warn('Could not load Wikipedia events', error)
			})
	})

	const context: Context = {
		get current() {
			return current
		},
	}

	setContext<Context>(key, context)

	return context
}

export const useWikipedia = (): Context => {
	return getContext<Context>(key)
}
