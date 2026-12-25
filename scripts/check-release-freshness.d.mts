export interface FreshnessResult {
  readonly fresh: boolean
  readonly reason: string
}

export interface FreshnessCheckInput {
  readonly currentVersion: string
  readonly tags: readonly string[]
  readonly mainVersion: string
}

export interface ReadMainPackageVersionOptions {
  readonly fetchImpl?: typeof fetch
  readonly apiUrl?: string
  readonly repository?: string
  readonly token?: string
  readonly branch?: string
}

export interface RunFreshnessCheckOptions {
  readonly repositoryRoot?: string
  readonly fetchImpl?: typeof fetch
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly log?: (line: string) => void
}

export function checkReleaseFreshness(
  input: FreshnessCheckInput,
): FreshnessResult

export function readMainPackageVersion(
  options?: ReadMainPackageVersionOptions,
): Promise<string>

export function runFreshnessCheck(
  options?: RunFreshnessCheckOptions,
): Promise<FreshnessResult>
