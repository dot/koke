// Only the fields used here, so tests can import this without the browser-only api.ts.
type Subject = { subject_id: number; parent_id: number | null; name: string }

export type Row = { parent: Subject; children: Subject[] }

// One row per parent with its children after it, in the learner's order (L2). `subjects` are the
// visible ones, as GET /api/state sends them.
export function subjectRows(subjects: Subject[]): Row[] {
  return subjects
    .filter((s) => s.parent_id === null)
    .map((parent) => ({ parent, children: subjects.filter((c) => c.parent_id === parent.subject_id) }))
}

// The whole list after the siblings under `parentId` (null: top level) take the order `ids`, each
// parent followed by its children, ready for PUT /api/subjects/order (L9).
export function reorderSiblings<S extends Subject>(subjects: S[], parentId: number | null, ids: number[]): S[] {
  const byId = new Map(subjects.map((s) => [s.subject_id, s]))
  const under = (pid: number | null) =>
    pid === parentId ? ids.flatMap((id) => byId.get(id) ?? []) : subjects.filter((s) => s.parent_id === pid)
  return under(null).flatMap((p) => [p, ...under(p.subject_id)])
}
