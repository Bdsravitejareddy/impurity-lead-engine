// In-app navigation: change the address and tell the app, without reloading
// the page (a reload stops pastes that are still saving in the background).
export function openPath(path: string) {
  if (window.location.pathname + window.location.search === path) return
  history.pushState({}, '', path)
  window.dispatchEvent(new PopStateEvent('popstate'))
  window.scrollTo({ top: 0 })
}

/** For a click on a plain link to a contact page: the path to open in-app, or null to let the browser handle it. */
export function inAppPath(e: { defaultPrevented: boolean; button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; target: EventTarget | null }, origin = window.location.origin): string | null {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return null
  const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null
  if (!a || (a.target && a.target !== '_self') || a.hasAttribute('download')) return null
  const url = new URL(a.href, origin)
  if (url.origin !== origin || !/^\/contacts\//.test(url.pathname)) return null
  return url.pathname + url.search
}
