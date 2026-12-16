// L7, L8, fixed in v1. A session that ended sooner is neither counted nor listed: it filters out
// a start tapped by mistake. Every counted day is at least this long, so it is the lightest shade.
export const MIN_SESSION_MINUTES = 3

// L7, docs/screens.md: the minutes from which each shade starts, the same in every view.
export const SHADE_STEPS = [MIN_SESSION_MINUTES, 30, 60, 120] as const
