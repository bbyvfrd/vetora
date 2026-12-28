import type { CSSProperties } from 'react'

/** Layout glue: what a form or a section holds, one under another with the page body's own gap. */
export const stacked: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }

/** Layout glue: names in a table's column: one long word breaks, so the row's buttons stay on the screen. */
export const names: CSSProperties = { minWidth: '9rem', overflowWrap: 'anywhere' }

/** Layout glue: the small buttons of a table's row, side by side. */
export const rowActions: CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)' }
