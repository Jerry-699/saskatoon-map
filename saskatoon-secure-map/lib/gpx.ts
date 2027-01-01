export type RoutePoint = { lat: number; lng: number }
export type RouteSegments = RoutePoint[][]

/**
 * Extract drawable GPX track segments and routes, preserving their boundaries.
 * This bounded GPX reader accepts ordinary GPX 1.0/1.1 and namespace prefixes.
 * It never resolves XML entities or external resources; DTDs are rejected.
 */
export function parseGpxSegments(xml: string): RouteSegments {
  const invalid = () => new Error('Invalid GPX XML.')
  const namePattern = '[A-Za-z_][A-Za-z0-9_.:-]*'
  const openName = new RegExp('^<(' + namePattern + ')')
  const closeName = new RegExp('^</(' + namePattern + ')\\s*>$')
  const tagOrText = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<\/?[A-Za-z_][\w.:-]*(?:[^<>"']|"[^"]*"|'[^']*')*>|[^<]+/gy
  const attr = new RegExp('\\s+(' + namePattern + ')\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\')', 'gy')
  const localName = (name: string) => name.split(':').pop()
  const stack: string[] = []
  const segments: RouteSegments = []
  let active: { depth: number; pointTag: 'trkpt' | 'rtept'; points: RoutePoint[] } | null = null
  let rootSeen = false
  let rootClosed = false
  let cursor = 0

  function finishLine() {
    if (!active) return
    if (active.points.length >= 2) segments.push(active.points)
    active.points = []
  }

  function coordinate(value: string | undefined): number {
    if (value === undefined) return NaN
    // Character references are safe to decode; named/external entities are not resolved.
    const decoded = value.replace(/&#(x[0-9a-fA-F]+|[0-9]+);/g, (_, code: string) => {
      const n = code[0] === 'x' ? parseInt(code.slice(1), 16) : Number(code)
      return Number.isInteger(n) && n >= 0 && n <= 0x10ffff
        ? String.fromCodePoint(n) : '\uFFFD'
    }).trim()
    return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(decoded) ? Number(decoded) : NaN
  }

  while (cursor < xml.length) {
    tagOrText.lastIndex = cursor
    const token = tagOrText.exec(xml)?.[0]
    if (!token) throw invalid() // Includes unsupported declarations such as DOCTYPE.
    cursor = tagOrText.lastIndex

    if (token.startsWith('<!--') || token.startsWith('<?')) continue
    if (token.startsWith('<![CDATA[')) {
      if (!stack.length) throw invalid()
      continue
    }
    if (!token.startsWith('<')) {
      if (!stack.length && token.replace(/^\uFEFF/, '').trim()) throw invalid()
      continue
    }

    if (token.startsWith('</')) {
      const name = token.match(closeName)?.[1]
      if (!name || stack[stack.length - 1] !== name) throw invalid()
      if (active && stack.length === active.depth) {
        finishLine()
        active = null
      }
      stack.pop()
      if (!stack.length) rootClosed = true
      continue
    }

    const name = token.match(openName)?.[1]
    if (!name) throw invalid()
    const local = localName(name)
    const parent = stack.length ? localName(stack[stack.length - 1]) : ''
    const selfClosing = token.endsWith('/>')
    const attributeEnd = token.length - (selfClosing ? 2 : 1)
    const attributes = new Map<string, string>()
    let pos = name.length + 1
    // Read full quoted attributes instead of matching lat/lon inside other values.
    while (pos < attributeEnd) {
      if (!token.slice(pos, attributeEnd).trim()) break
      attr.lastIndex = pos
      const entry = attr.exec(token)
      if (!entry || attr.lastIndex > attributeEnd || attributes.has(entry[1])) throw invalid()
      attributes.set(entry[1], entry[2] ?? entry[3])
      pos = attr.lastIndex
    }

    if (!stack.length) {
      if (rootSeen || rootClosed || local !== 'gpx') throw invalid()
      rootSeen = true
    }

    // Start a new line only at an actual GPX route or track-segment container.
    if ((local === 'trkseg' && parent === 'trk' && stack.length === 2) ||
        (local === 'rte' && parent === 'gpx' && stack.length === 1)) {
      active = { depth: stack.length + 1, pointTag: local === 'trkseg' ? 'trkpt' : 'rtept', points: [] }
    } else if (active && stack.length === active.depth && local === active.pointTag) {
      const lat = coordinate(attributes.get('lat'))
      const lng = coordinate(attributes.get('lon'))
      if (Number.isFinite(lat) && Number.isFinite(lng) &&
          Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
        active.points.push({ lat, lng })
      } else {
        // A bad point is a gap, not permission to join the two sides.
        finishLine()
      }
    }

    if (!selfClosing) {
      stack.push(name)
    } else {
      if (active && active.depth === stack.length + 1 &&
          (local === 'trkseg' || local === 'rte')) {
        finishLine()
        active = null
      }
      if (!stack.length) rootClosed = true
    }
  }
  if (!rootSeen || !rootClosed || stack.length) throw invalid()
  return segments
}
