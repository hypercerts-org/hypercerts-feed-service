/** Organization quality categories understood by the Certified Orglabeler policy. */
export const ORGANIZATION_QUALITIES = [
  'high-quality',
  'standard',
  'draft',
  'likely-test',
] as const

/** A quality category that a trusted Orglabeler can assign to an organization. */
export type OrganizationQuality = (typeof ORGANIZATION_QUALITIES)[number]

/** Collections that can produce events in the Hypercerts feed. */
export const FEED_COLLECTIONS = [
  'org.hypercerts.claim.activity',
  'org.hypercerts.collection',
  'org.hypercerts.context.evaluation',
  'org.hypercerts.context.measurement',
  'org.hypercerts.context.attachment',
  'app.certified.badge.award',
] as const

/** Account-quality rules applied to known organizations before selecting events. */
export interface OrganizationQualityPolicy {
  /** Quality categories that are allowed to remain in the author scope. */
  readonly allowed: readonly OrganizationQuality[]
  /** Whether a known organization without an active trusted label qualifies. */
  readonly includeUnrated: boolean
}
