/**
 * Show what a link leads to in a new tab; whether it did. The tab is opened by the press itself, or the browser would
 * block it, and led there once the link is asked for and there. Call it from the press, before anything is awaited.
 */
export async function openInTab(link: () => Promise<string | undefined>): Promise<boolean> {
  const tab = window.open('', '_blank')
  const url = await link()
  if (tab && url) {
    tab.opener = null
    tab.location.replace(url)
    return true
  }
  tab?.close()
  return false
}
