import { z } from 'zod'

/**
 * Live updates (spec 0001, "Live updates"; spec #79): GET /api/p/{practiceId}/events streams the name of what changed
 * in the practice, never what it changed to, and the pages that show it ask again.
 */

/** What a page can be told has changed. */
export const LIVE_TOPICS = ['schedule', 'visits'] as const
export const LiveTopic = z.enum(LIVE_TOPICS)
export type LiveTopic = z.infer<typeof LiveTopic>
