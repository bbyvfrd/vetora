import type { CSSProperties } from 'react'

/** Layout glue: what a form or a section holds, one under another with the page body's own gap. */
export const stacked: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }
