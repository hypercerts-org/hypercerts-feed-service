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
    throw new Error(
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

const actorRefForRow = (row: ViewFeedRow): ViewPartyRef => ({
  $type: 'org.hypercerts.view.defs#accountRef',
  did: row.actorDid,
})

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
  const rules = rulesByKind(grouping.rules)
  const entries: ViewFeedEntry[] = []
  let open: OpenGroup | undefined
  let lastComplete: ViewCursorPosition | undefined
  let nextIndex = 0
  let full = false

  const pushComplete = (
    entry: ViewFeedEntry,
    position: ViewCursorPosition,
  ): boolean => {
    entries.push(entry)
    lastComplete = position
    return entries.length >= limit
  }

  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]
    if (row === undefined) {
      throw new Error('View grouping row index is out of bounds.')
    }
    const candidate = candidateForRow(row, rules, grouping.window)

    if (open !== undefined && candidate?.key !== open.key) {
      const completed = open
      open = undefined
      if (pushComplete(buildGroupEntry(completed), completed.lastPosition)) {
        // The current raw row starts the next row; leave it for the next page.
        nextIndex = index
        full = true
        break
      }
    }

    if (candidate === undefined) {
      nextIndex = index + 1
      if (
        pushComplete(
          { type: 'item', row },
          { sortAt: row.sortAt, uri: row.uri },
        )
      ) {
        full = true
        break
      }
      continue
    }

    if (open === undefined) {
      open = createOpenGroup(candidate, row, limits.maxRefs)
    } else {
      addRowToOpenGroup(open, row, limits.maxRefs, candidate.actor)
    }
    nextIndex = index + 1

    if (open.count >= limits.maxGroupSize) {
      const completed = open
      open = undefined
      if (pushComplete(buildGroupEntry(completed), completed.lastPosition)) {
        full = true
        break
      }
    }
  }

  let droppedOpen = false
  if (!full && open !== undefined) {
    if (endOfStream) {
      pushComplete(buildGroupEntry(open), open.lastPosition)
    } else {
      // The scan budget ended before this trailing group could be proven
      // complete. Drop it; the cursor stays on the last complete row.
      droppedOpen = true
    }
  }

  const hasUnreadRows = nextIndex < rows.length
  const needsCursor = droppedOpen || hasUnreadRows || !endOfStream
  if (needsCursor && lastComplete === undefined) {
    throw new Error(
      'View grouping reached the scan budget without completing a feed row; raise maxScanRows or lower maxGroupSize so grouped pagination can advance.',
    )
  }
  return {
    entries,
    ...(needsCursor && lastComplete !== undefined
      ? { nextPosition: lastComplete }
      : {}),
  }
}
