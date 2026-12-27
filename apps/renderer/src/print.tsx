import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import type { RenderRequest } from '@vetora/contracts'
import { DocumentSheet, documentTitle } from '@vetora/documents'
import { type Browser, chromium } from 'playwright-core'
import { renderToStaticMarkup } from 'react-dom/server'
import { config } from './config.js'

/**
 * A document's sheet, printed to PDF by Chromium (ADR 0004, ADR 0018). The page is whole as it is handed over, with the
 * stylesheet and the font inside it: no script of it runs, and it reaches nothing.
 */

/** Longer than a document of many pages takes, shorter than whoever waits for it goes on waiting. */
const PRINT_WITHIN_MS = 15_000

const styles = fileURLToPath(import.meta.resolve('@vetora/ui/styles.css'))

/** The design system's stylesheet in one piece, its parts and its font in place of their addresses. */
async function stylesheet(): Promise<string> {
  const part = (name: string) => readFile(new URL(name, `file://${styles}`), 'utf8')
  const font = await readFile(fileURLToPath(import.meta.resolve('@vetora/ui/fonts/Roboto-Variable.woff2')))
  const css = `${await part('./tokens.css')}\n${await part('./components.css')}`
  return css.replace(/url\("[^"]*Roboto-Variable\.woff2"\)/, `url("data:font/woff2;base64,${font.toString('base64')}")`)
}
let style: Promise<string> | undefined

async function pageOf({ contents, language, logo }: RenderRequest): Promise<string> {
  style ??= stylesheet()
  return `<!doctype html>${renderToStaticMarkup(
    <html lang={language}>
      <head>
        <meta charSet="utf-8" />
        <title>{documentTitle(contents, language)}</title>
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: the repo's own stylesheet, which React would escape. */}
        <style dangerouslySetInnerHTML={{ __html: await style }} />
      </head>
      <body>
        <DocumentSheet contents={contents} language={language} logo={logo} />
      </body>
    </html>,
  )}`
}

let running: Promise<Browser> | undefined

/** One browser for as long as it lives; the next document starts another when it is gone. */
function browser(): Promise<Browser> {
  running ??= chromium
    .launch({ executablePath: config.CHROMIUM_PATH })
    .then((started) => {
      started.on('disconnected', () => {
        running = undefined
      })
      return started
    })
    .catch((error: unknown) => {
      running = undefined
      throw error
    })
  return running
}

/** The document as a PDF, on the paper its sheet asks for. */
export async function print(request: RenderRequest): Promise<Buffer> {
  const html = await pageOf(request)
  const context = await (await browser()).newContext({ javaScriptEnabled: false, offline: true })
  // Playwright gives neither the PDF nor what runs in the page a time to be done by: closing the page ends either.
  const late = setTimeout(() => void context.close(), PRINT_WITHIN_MS)
  try {
    const page = await context.newPage()
    await page.setContent(html)
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    return await page.pdf({ preferCSSPageSize: true, printBackground: true, tagged: true })
  } finally {
    clearTimeout(late)
    await context.close()
  }
}

/** Close the browser, if one was started. */
export async function closeBrowser(): Promise<void> {
  await (await running)?.close()
}
