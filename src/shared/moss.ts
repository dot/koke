// L7, fixed in v1. A day below this is shown and counted as a day without study: it filters out
// a start tapped by mistake, and it is the moss's lightest shade.
export const MIN_STUDY_MINUTES = 3

// L7, docs/screens.md: the minutes from which each shade starts, the same in every view.
export const SHADE_STEPS = [MIN_STUDY_MINUTES, 30, 60, 120] as const
