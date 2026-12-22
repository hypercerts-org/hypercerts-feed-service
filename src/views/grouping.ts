import { accountRef } from './refs.js'
import type {
  ViewCursorPosition,
  ViewFeedCursorPositionResult,
  ViewFeedEntry,
  ViewFeedGroupEntry,
  ViewFeedRow,
  ViewGroupingConfig,
  ViewGroupingRule,
  ViewGroupingWindow,
  ViewKind,
  ViewPartyRef,
} from './types.js'

/** Default maximum items collapsed into one group before a new group starts. */
export const DEFAULT_MAX_GROUP_SIZE = 200
/** Default maximum distinct refs retained in each group ref array. */
export const DEFAULT_MAX_GROUP_REFS = 10
/** Default maximum raw rows read and processed for one page request. */
export const DEFAULT_MAX_SCAN_ROWS = 2000

export interface ViewGroupingLimits {
  readonly maxGroupSize: number
  readonly maxRefs: number
  readonly maxScanRows: number
}

const positiveInteger = (
  name: string,
  value: number | undefined,
  fallback: number,
): number => {
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(
      `View grouping ${name} must be a positive integer; configure a value of at least 1 before serving grouped feed rows.`,
    )
  }
  return value
}

/** Resolves and validates configured grouping limits with documented defaults. */
export const resolveViewGroupingLimits = (
  grouping: ViewGroupingConfig,
): ViewGroupingLimits => {
  const maxGroupSize = positiveInteger(
    'maxGroupSize',
    grouping.maxGroupSize,
    DEFAULT_MAX_GROUP_SIZE,
  )
  const maxRefs = positiveInteger(
    'maxRefs',
    grouping.maxRefs,
    DEFAULT_MAX_GROUP_REFS,
  )
  const maxScanRows = positiveInteger(
    'maxScanRows',
    grouping.maxScanRows,
    DEFAULT_MAX_SCAN_ROWS,
  )
  if (maxGroupSize > maxScanRows) {
    throw new Error(
      `View grouping maxGroupSize (${String(maxGroupSize)}) cannot exceed maxScanRows (${String(maxScanRows)}); raise maxScanRows or lower maxGroupSize so every group can close within one request's scan budget.`,
    )
  }
  return { maxGroupSize, maxRefs, maxScanRows }
}

/** Canonical identity of one accountRef or recordRef; CIDs do not change identity. */
export const viewPartyRefKey = (ref: ViewPartyRef): string =>
  ref.$type === 'org.hypercerts.view.defs#accountRef'
    ? `account:${ref.did}`
    : `record:${ref.uri}`

const BUCKET_WINDOWS: ReadonlyMap<string, (timestamp: number) => string> =
  new Map([
    ['hour', (timestamp) => new Date(timestamp).toISOString().slice(0, 13)],
  ])

/** UTC bucket key for one row's sort timestamp under the configured window. */
export const viewGroupingBucket = (
  sortAt: string,
  window: ViewGroupingWindow,
): string => {
  const bucket = BUCKET_WINDOWS.get(window)
  if (bucket === undefined) {
    throw new Error(
      `View grouping window ${JSON.stringify(window)} is not supported; configure the supported window "hour" and retry.`,
    )
  }
  const timestamp = Date.parse(sortAt)
  if (Number.isNaN(timestamp)) {
    throw new TypeError(
      `View grouping encountered invalid sortAt timestamp ${JSON.stringify(sortAt)}; verify the feed SQL sort value before serving grouped rows.`,
    )
  }
  // ISO UTC text YYYY-MM-DDTHH starts with the exact UTC hour bucket.
  return bucket(timestamp)
}

const rulesByKind = (
  rules: readonly ViewGroupingRule[],
): ReadonlyMap<ViewKind, ViewGroupingRule> => {
  const byKind = new Map<ViewKind, ViewGroupingRule>()
  for (const rule of rules) {
    if (byKind.has(rule.kind)) {
      throw new Error(
        `View grouping config declares kind ${JSON.stringify(rule.kind)} more than once; keep one anchor rule per grouped kind.`,
      )
    }
    byKind.set(rule.kind, rule)
  }
  return byKind
}

interface GroupCandidate {
  readonly rule: ViewGroupingRule
  readonly key: string
  readonly actor: ViewPartyRef
}

const actorRefForRow = (row: ViewFeedRow): ViewPartyRef => {
  const ref = accountRef(row.actorDid)
  if (ref === undefined) {
    throw new Error(
      'View grouping encountered an invalid actor DID; verify the feed SQL row mapping before serving grouped view pages.',
    )
  }
  return ref
}

const candidateForRow = (
  row: ViewFeedRow,
  rules: ReadonlyMap<ViewKind, ViewGroupingRule>,
  window: ViewGroupingWindow,
): GroupCandidate | undefined => {
  const rule = rules.get(row.kind)
  if (rule === undefined) return undefined
  const actor = actorRefForRow(row)
  const anchorRef = rule.anchor === 'actor' ? actor : row.subject
  if (anchorRef === undefined) return undefined
  // Rows are ordered newest first, so consecutive equal keys form one run.
  const key = JSON.stringify([
    row.kind,
    viewGroupingBucket(row.sortAt, window),
    rule.anchor,
    viewPartyRefKey(anchorRef),
  ])
  return { rule, key, actor }
}

interface OpenGroup {
  readonly kind: ViewKind
  readonly anchor: ViewGroupingRule['anchor']
  readonly key: string
  readonly actors: ViewPartyRef[]
  readonly actorKeys: Set<string>
  readonly subjects: ViewPartyRef[]
  readonly subjectKeys: Set<string>
  readonly sortAt: string
  from: string
  count: number
  lastPosition: ViewCursorPosition
}

const addDistinctRef = (
  refs: ViewPartyRef[],
  seen: Set<string>,
  ref: ViewPartyRef,
  maxRefs: number,
): void => {
  const key = viewPartyRefKey(ref)
  if (seen.has(key) || refs.length >= maxRefs) return
  seen.add(key)
  refs.push(ref)
}

const createOpenGroup = (
  candidate: GroupCandidate,
  row: ViewFeedRow,
  maxRefs: number,
): OpenGroup => {
  const group: OpenGroup = {
    kind: row.kind,
    anchor: candidate.rule.anchor,
    key: candidate.key,
    actors: [],
    actorKeys: new Set(),
    subjects: [],
    subjectKeys: new Set(),
    sortAt: row.sortAt,
    from: row.sortAt,
    count: 0,
    lastPosition: { sortAt: row.sortAt, uri: row.uri },
  }
  addRowToOpenGroup(group, row, maxRefs, candidate.actor)
  return group
}

const addRowToOpenGroup = (
  group: OpenGroup,
  row: ViewFeedRow,
  maxRefs: number,
  actor = actorRefForRow(row),
): void => {
  addDistinctRef(group.actors, group.actorKeys, actor, maxRefs)
  if (row.subject !== undefined) {
    addDistinctRef(group.subjects, group.subjectKeys, row.subject, maxRefs)
  }
  group.count += 1
  group.from = row.sortAt
  group.lastPosition = { sortAt: row.sortAt, uri: row.uri }
}

const buildGroupEntry = (group: OpenGroup): ViewFeedGroupEntry => ({
  type: 'group',
  kind: group.kind,
  anchor: group.anchor,
  count: group.count,
  actors: [...group.actors],
  ...(group.subjects.length === 0 ? {} : { subjects: [...group.subjects] }),
  sortAt: group.sortAt,
  from: group.from,
})

export interface GroupViewFeedRowsInput {
  readonly rows: readonly ViewFeedRow[]
  /** True only when the backend proved there are no further raw rows beyond this array. */
  readonly endOfStream: boolean
  readonly limit: number
  readonly grouping: ViewGroupingConfig
}

interface GroupedPageState {
  readonly entries: ViewFeedEntry[]
  readonly rules: ReadonlyMap<ViewKind, ViewGroupingRule>
  readonly window: ViewGroupingWindow
  readonly limit: number
  readonly maxRefs: number
  readonly maxGroupSize: number
  open: OpenGroup | undefined
  lastComplete: ViewCursorPosition | undefined
  nextIndex: number
}

const pushCompleteEntry = (
  state: GroupedPageState,
  entry: ViewFeedEntry,
  position: ViewCursorPosition,
): boolean => {
  state.entries.push(entry)
  state.lastComplete = position
  return state.entries.length >= state.limit
}

const closeOpenGroupIfKeyChanged = (
  state: GroupedPageState,
  candidate: GroupCandidate | undefined,
  rowIndex: number,
): boolean => {
  const open = state.open
  if (open === undefined || candidate?.key === open.key) return false
  state.open = undefined
  if (!pushCompleteEntry(state, buildGroupEntry(open), open.lastPosition)) {
    return false
  }
  state.nextIndex = rowIndex
  return true
}

const finishItemRow = (
  state: GroupedPageState,
  row: ViewFeedRow,
  rowIndex: number,
): boolean => {
  state.nextIndex = rowIndex + 1
  return pushCompleteEntry(
    state,
    { type: 'item', row },
    { sortAt: row.sortAt, uri: row.uri },
  )
}

const extendOpenGroup = (
  state: GroupedPageState,
  candidate: GroupCandidate,
  row: ViewFeedRow,
  rowIndex: number,
): boolean => {
  let open = state.open
  if (open === undefined) {
    open = createOpenGroup(candidate, row, state.maxRefs)
    state.open = open
  } else {
    addRowToOpenGroup(open, row, state.maxRefs, candidate.actor)
  }
  state.nextIndex = rowIndex + 1
  if (open.count < state.maxGroupSize) return false
  state.open = undefined
  return pushCompleteEntry(state, buildGroupEntry(open), open.lastPosition)
}

const processRow = (
  state: GroupedPageState,
  row: ViewFeedRow,
  rowIndex: number,
): boolean => {
  const candidate = candidateForRow(row, state.rules, state.window)
  if (closeOpenGroupIfKeyChanged(state, candidate, rowIndex)) return true
  if (candidate === undefined) {
    return finishItemRow(state, row, rowIndex)
  }
  return extendOpenGroup(state, candidate, row, rowIndex)
}

const finalizeTrailingGroup = (
  state: GroupedPageState,
  endOfStream: boolean,
  full: boolean,
): boolean => {
  const open = state.open
  if (full || open === undefined) return false
  if (!endOfStream) return true
  state.open = undefined
  pushCompleteEntry(state, buildGroupEntry(open), open.lastPosition)
  return false
}

/**
 * Groups consecutive raw rows into flat item or anchored group entries.
 * A group is emitted only once it is complete (key changes, max size reached,
 * or end-of-stream); an incomplete trailing group at the scan budget is dropped
 * so the next cursor retries it without splitting the group across pages.
 */
export const groupViewFeedRows = (
  input: GroupViewFeedRowsInput,
): ViewFeedCursorPositionResult => {
  const { rows, endOfStream, limit, grouping } = input
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new Error(
      `View grouping limit must be a positive integer; received ${String(limit)}.`,
    )
  }
  const limits = resolveViewGroupingLimits(grouping)
  const state: GroupedPageState = {
    entries: [],
    rules: rulesByKind(grouping.rules),
    window: grouping.window,
    limit,
    maxRefs: limits.maxRefs,
    maxGroupSize: limits.maxGroupSize,
    open: undefined,
    lastComplete: undefined,
    nextIndex: 0,
  }
  let full = false
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]
    if (row === undefined) {
      throw new Error('View grouping row index is out of bounds.')
    }
    if (processRow(state, row, index)) {
      full = true
      break
    }
  }

  const droppedOpen = finalizeTrailingGroup(state, endOfStream, full)
  const hasUnreadRows = state.nextIndex < rows.length
  const needsCursor = droppedOpen || hasUnreadRows || !endOfStream
  if (needsCursor && state.lastComplete === undefined) {
    throw new Error(
      'View grouping reached the scan budget without completing a feed row; raise maxScanRows or lower maxGroupSize so grouped pagination can advance.',
    )
  }
  return {
    entries: state.entries,
    ...(needsCursor && state.lastComplete !== undefined
      ? { nextPosition: state.lastComplete }
      : {}),
  }
}
