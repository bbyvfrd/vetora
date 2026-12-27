import type { CSSProperties } from 'react'

/** Layout glue: what a form or a section holds, one under another with the page body's own gap. */
export const stacked: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }

/** Layout glue: the small buttons of a table's row, side by side. */
export const rowActions: CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)' }
