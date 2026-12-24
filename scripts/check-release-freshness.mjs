import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const STABLE_VERSION_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)$/
const STABLE_TAG_PATTERN = /^v\d+\.\d+\.\d+$/
const REQUEST_TIMEOUT_MS = 30_000
const GIT_EXECUTABLE = '/usr/bin/git'

const parseStableVersion = (value) => {
  const match = STABLE_VERSION_PATTERN.exec(value.trim())
  if (match === null) return null
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

const trimTrailingSlashes = (value) => {
  let end = value.length
  while (end > 0 && value.charAt(end - 1) === '/') {
    end -= 1
  }
  return value.slice(0, end)
}

const compareVersions = (left, right) => {
  for (let index = 0; index < 3; index += 1) {
    const difference = left[index] - right[index]
    if (difference !== 0) return difference
  }
  return 0
}

/**
 * Compare the current release with stable release tags and the version on
 * main. Non-version and prerelease tags are ignored.
 */
export const checkReleaseFreshness = ({
  currentVersion,
  tags,
  mainVersion,
}) => {
  const current = parseStableVersion(currentVersion)
  if (current === null) {
    throw new Error(
      `Current package version ${JSON.stringify(currentVersion)} is not a stable X.Y.Z version; cannot verify Lexicon publication freshness.`,
    )
  }
  const main = parseStableVersion(mainVersion)
  if (main === null) {
    throw new Error(
      `Main package version ${JSON.stringify(mainVersion)} is not a stable X.Y.Z version; cannot verify Lexicon publication freshness.`,
    )
  }

  let newerTag
  for (const tag of tags) {
    if (!STABLE_TAG_PATTERN.test(tag)) continue
    const parsed = parseStableVersion(tag)
    if (parsed === null || compareVersions(parsed, current) <= 0) continue
    if (
      newerTag === undefined ||
      compareVersions(parsed, newerTag.parsed) > 0
    ) {
      newerTag = { tag, parsed }
    }
  }

  const reasons = []
  if (newerTag !== undefined) {
    reasons.push(`newer release tag ${newerTag.tag}`)
  }
  if (compareVersions(main, current) > 0) {
    reasons.push(`newer main package version ${mainVersion}`)
  }
  return { fresh: reasons.length === 0, reason: reasons.join(' and ') }
}

/** Read the package version from the repository's main branch. */
export const readMainPackageVersion = async ({
  fetchImpl = fetch,
  apiUrl = process.env.GITHUB_API_URL ?? 'https://api.github.com',
  repository = process.env.GITHUB_REPOSITORY,
  token = process.env.GH_TOKEN,
  branch = 'main',
}) => {
  if (typeof repository !== 'string' || repository.length === 0) {
    throw new Error(
      'GITHUB_REPOSITORY is required to verify release freshness; set it for this step.',
    )
  }
  const url = `${trimTrailingSlashes(apiUrl)}/repos/${repository}/contents/package.json?ref=${encodeURIComponent(branch)}`
  let response
  try {
    response = await fetchImpl(url, {
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${typeof token === 'string' ? token : ''}`,
        'x-github-api-version': '2022-11-28',
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch (error) {
    throw new Error(
      `Reading package.json on ${branch} for ${repository} failed: ${error.message}`,
      { cause: error },
    )
  }
  if (!response.ok) {
    throw new Error(
      `Reading package.json on ${branch} for ${repository} failed with HTTP ${response.status}; cannot verify release freshness.`,
    )
  }
  let payload
  try {
    payload = await response.json()
  } catch (error) {
    throw new Error(
      `Reading package.json on ${branch} for ${repository} returned invalid JSON: ${error.message}`,
      { cause: error },
    )
  }
  if (
    typeof payload !== 'object' ||
    payload === null ||
    !('content' in payload) ||
    typeof payload.content !== 'string'
  ) {
    throw new Error(
      `Reading package.json on ${branch} for ${repository} returned no file content; cannot verify release freshness.`,
    )
  }
  let packageJson
  try {
    packageJson = JSON.parse(
      Buffer.from(payload.content, 'base64').toString('utf8'),
    )
  } catch (error) {
    throw new Error(
      `Decoding package.json on ${branch} for ${repository} failed: ${error.message}`,
      { cause: error },
    )
  }
  if (
    typeof packageJson !== 'object' ||
    packageJson === null ||
    !('version' in packageJson) ||
    typeof packageJson.version !== 'string'
  ) {
    throw new Error(
      `package.json on ${branch} for ${repository} has no string version; cannot verify release freshness.`,
    )
  }
  return packageJson.version
}

/** Run the freshness check against a checkout and write the `fresh` output. */
export const runFreshnessCheck = async ({
  repositoryRoot = process.cwd(),
  fetchImpl = fetch,
  env = process.env,
  log = console.log,
} = {}) => {
  const packageJson = JSON.parse(
    readFileSync(join(repositoryRoot, 'package.json'), 'utf8'),
  )
  if (
    typeof packageJson !== 'object' ||
    packageJson === null ||
    !('version' in packageJson) ||
    typeof packageJson.version !== 'string'
  ) {
    throw new Error(
      `package.json in ${repositoryRoot} has no string version; cannot verify Lexicon publication freshness.`,
    )
  }
  const tags = execFileSync(GIT_EXECUTABLE, ['tag', '--list', 'v*'], {
    cwd: repositoryRoot,
    encoding: 'utf8',
  })
    .split('\n')
    .map((tag) => tag.trim())
    .filter((tag) => tag.length > 0)
  const mainVersion = await readMainPackageVersion({
    fetchImpl,
    apiUrl: env.GITHUB_API_URL,
    repository: env.GITHUB_REPOSITORY,
    token: env.GH_TOKEN,
  })
  const result = checkReleaseFreshness({
    currentVersion: packageJson.version,
    tags,
    mainVersion,
  })
  if (result.fresh) {
    log(`Release ${packageJson.version} is fresh for Lexicon publication.`)
  } else {
    log(
      `::notice::Skipping org.hypercerts.view.* Lexicon publication: ${result.reason} already exists.`,
    )
  }
  const outputPath = env.GITHUB_OUTPUT
  if (typeof outputPath === 'string' && outputPath.length > 0) {
    appendFileSync(outputPath, `fresh=${result.fresh}\n`)
  }
  return result
}

const isEntrypoint = () => {
  const entry = process.argv[1]
  if (entry === undefined) return false
  return import.meta.url === pathToFileURL(entry).href
}

if (isEntrypoint()) {
  try {
    await runFreshnessCheck()
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
