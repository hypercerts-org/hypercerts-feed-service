import type { QueryResultRow } from 'pg'

import { parseJsonRecord } from './json-record.js'

const ACTOR_QUERY = `
  WITH requested(did) AS (
    SELECT DISTINCT did
    FROM unnest($1::text[]) AS input(did)
  )
  SELECT
    requested.did AS requested_did,
    certified_profile.record AS certified_profile_json,
    EXISTS (
      SELECT 1
      FROM happyview_records AS organization
      WHERE organization.uri =
        'at://' || requested.did || '/app.certified.actor.organization/self'
        AND organization.collection = 'app.certified.actor.organization'
        AND organization.did = requested.did
    ) AS is_organization
  FROM requested
  LEFT JOIN happyview_records AS certified_profile
    ON certified_profile.uri =
      'at://' || requested.did || '/app.certified.actor.profile/self'
   AND certified_profile.collection = 'app.certified.actor.profile'
   AND certified_profile.did = requested.did
`

export interface ViewActorQueryRow extends QueryResultRow {
  readonly requested_did: string
  readonly certified_profile_json: unknown
  readonly is_organization: boolean
}

/** Current Certified profile and organization presence for one requested DID. */
export interface ViewActorContext {
  readonly did: string
  readonly certifiedProfile?: unknown
  readonly isOrganization: boolean
}

export interface ViewActorQueryExecutor {
  query(
    text: string,
    values?: readonly unknown[],
  ): Promise<{ readonly rows: readonly ViewActorQueryRow[] }>
}

export interface ViewActorReader {
  getByDids(
    dids: readonly string[],
  ): Promise<ReadonlyMap<string, ViewActorContext>>
}

/** Reads current Certified profile rows and organization presence in one batch. */
export class PostgresViewActorReader implements ViewActorReader {
  constructor(private readonly database: ViewActorQueryExecutor) {}

  async getByDids(
    dids: readonly string[],
  ): Promise<ReadonlyMap<string, ViewActorContext>> {
    const uniqueDids = [...new Set(dids)]
    const contexts = new Map<string, ViewActorContext>(
      uniqueDids.map((did) => [did, { did, isOrganization: false }]),
    )
    if (uniqueDids.length === 0) return contexts

    const result = await this.database.query(ACTOR_QUERY, [uniqueDids])
    const seenDids = new Set<string>()
    for (const row of result.rows) {
      if (!contexts.has(row.requested_did)) {
        throw new Error(
          'View actor query returned an unrequested DID; verify the requested-DID projection and bind order before serving hydrated view pages.',
        )
      }
      if (seenDids.has(row.requested_did)) {
        throw new Error(
          'View actor query returned duplicate rows for the same requested DID; verify the profile and organization joins preserve one row per DID before serving hydrated view pages.',
        )
      }
      seenDids.add(row.requested_did)
      const certifiedProfile = parseJsonRecord(row.certified_profile_json)
      contexts.set(row.requested_did, {
        did: row.requested_did,
        isOrganization: row.is_organization,
        ...(certifiedProfile === undefined ? {} : { certifiedProfile }),
      })
    }
    return contexts
  }
}
