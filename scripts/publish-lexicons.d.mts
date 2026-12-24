export interface PublishTarget {
  readonly authorityPrefix: string
  readonly did: string
  readonly pds: string
  readonly collection: string
  readonly dnsName: string
  readonly dnsZone: string
  readonly passwordEnv: string
}

export const PUBLISH_TARGET: PublishTarget

export interface OwnedLexicon {
  readonly id: string
  readonly path: string
  readonly document: Readonly<Record<string, unknown>>
}

export interface PublishedLexicon {
  readonly cid: string
  readonly value: Readonly<Record<string, unknown>>
}

export interface LexiconChange extends OwnedLexicon {
  readonly action: 'create' | 'update'
  readonly swapCid: string | null
}

export interface LexiconPlan {
  readonly create: readonly LexiconChange[]
  readonly update: readonly LexiconChange[]
  readonly unchanged: readonly string[]
  readonly networkOnly: readonly { readonly id: string; readonly cid: string }[]
}

export type FetchLike = (
  input: URL | string,
  init?: RequestInit,
) => Promise<Response>

export type LookupTxt = (
  name: string,
) => Promise<readonly (readonly string[])[]>

export interface PublisherOptions {
  readonly repositoryRoot: string
  readonly mode?: 'plan' | 'publish'
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly fetchImpl?: FetchLike
  readonly lookupTxt: LookupTxt
  readonly log?: (line: string) => void
}

export function canonicalJson(value: unknown): string

export function collectOwnedLexicons(
  repositoryRoot: string,
): Promise<OwnedLexicon[]>

export function diffLexicons(
  owned: readonly OwnedLexicon[],
  published: ReadonlyMap<string, PublishedLexicon>,
): LexiconPlan

export function validateAuthorityTxt(
  records: readonly (readonly string[])[],
  target?: PublishTarget,
): void

export function lookupAuthoritativeTxt(
  name: string,
  zone: string,
): Promise<string[][]>

export function listPublishedLexicons(options?: {
  readonly target?: PublishTarget
  readonly fetchImpl?: FetchLike
}): Promise<Map<string, PublishedLexicon>>

export function runPublisher(options: PublisherOptions): Promise<LexiconPlan>
