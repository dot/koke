import { describe, expect, it } from 'vitest'
import { reorderSiblings } from '../src/app/subjects.ts'

const s = (subject_id: number, name: string, parent_id: number | null = null) => ({ subject_id, parent_id, name })
// 国語, 数学 > 数I, 数A, 英語 in the learner's order.
const subjects = [s(1, '国語'), s(2, '数学'), s(3, '数I', 2), s(4, '数A', 2), s(5, '英語')]
const names = (list: typeof subjects) => list.map((x) => x.name)

describe('reorder by dragging (L9)', () => {
  it('puts top-level subjects in the new order and leaves every child under its parent', () => {
    expect(names(reorderSiblings(subjects, null, [5, 1, 2]))).toEqual(['英語', '国語', '数学', '数I', '数A'])
  })

  it("reorders one parent's children without moving anything else", () => {
    expect(names(reorderSiblings(subjects, 2, [4, 3]))).toEqual(['国語', '数学', '数A', '数I', '英語'])
  })

  it('keeps the list unchanged when the order is the same', () => {
    expect(reorderSiblings(subjects, null, [1, 2, 5])).toEqual(subjects)
  })
})
