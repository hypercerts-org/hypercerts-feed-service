export interface DiscoveredViewLexicon {
  readonly path: string
  readonly id: string
  readonly document: Readonly<Record<string, unknown>>
}

export interface DiscoveredFeedLexicon extends DiscoveredViewLexicon {
  readonly feedName: string
}

export interface DiscoveredFeedFolder {
  readonly feedName: string
  readonly configPath: string
  readonly queryPath: string
  readonly lexiconPath: string
}

export interface DiscoveredViewLexicons {
  readonly sharedViewLexicons: readonly DiscoveredViewLexicon[]
  readonly feedLexicons: readonly DiscoveredFeedLexicon[]
  readonly feedFolders: readonly DiscoveredFeedFolder[]
}

export function discoverViewLexicons(
  repositoryRoot: string,
): Promise<DiscoveredViewLexicons>

export function feedLexiconId(feedName: string): string

export function lexiconStagingPath(id: string): string
