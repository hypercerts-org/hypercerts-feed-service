import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  checkReleaseFreshness,
  readMainPackageVersion,
  runFreshnessCheck,
} from '../scripts/check-release-freshness.mjs'

const mainPackageResponse = (version: string): Response =>
  new Response(
    JSON.stringify({
      content: Buffer.from(JSON.stringify({ version })).toString('base64'),
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  )

const fetchMainPackage = (
  version: string,
): typeof fetch & { readonly calls: string[] } => {
  const calls: string[] = []
  const fetchImpl = (
    input: string | URL | Request,
    _init?: RequestInit,
  ): Promise<Response> => {
    calls.push(input instanceof Request ? input.url : String(input))
    return Promise.resolve(mainPackageResponse(version))
  }
  return Object.assign(fetchImpl, { calls })
}

const createGitFixture = async (
  version: string,
  tags: readonly string[],
): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'release-freshness-'))
  await writeFile(
    join(root, 'package.json'),
    `${JSON.stringify({ name: 'fixture', version }, null, 2)}\n`,
  )
  const git = (args: readonly string[]): void => {
    execFileSync('git', args, { cwd: root, stdio: 'ignore' })
  }
  git(['init'])
  git(['config', 'user.email', 'test@example.com'])
  git(['config', 'user.name', 'Test User'])
  git(['add', 'package.json'])
  git(['commit', '-m', 'init'])
  for (const tag of tags) git(['tag', tag])
  return root
}

describe('release freshness', () => {
  it('accepts the current release when only older, non-version, or prerelease tags exist', () => {
    expect(
      checkReleaseFreshness({
        currentVersion: '0.2.0',
        tags: ['v0.1.0', 'v0.2.0', 'version-test', 'v0.2.0-rc.1'],
        mainVersion: '0.2.0',
      }),
    ).toEqual({ fresh: true, reason: '' })
  })

  it('rejects a newer stable tag, ignoring prerelease and non-version tags in the reason', () => {
    expect(
      checkReleaseFreshness({
        currentVersion: '0.2.0',
        tags: ['v0.1.0', 'v0.3.0', 'version-test', 'v0.4.0-rc.1'],
        mainVersion: '0.2.0',
      }),
    ).toEqual({ fresh: false, reason: 'newer release tag v0.3.0' })
  })

  it('compares numeric version components instead of lexicographic strings', () => {
    expect(
      checkReleaseFreshness({
        currentVersion: '0.9.0',
        tags: ['v0.10.0', 'v0.9.0'],
        mainVersion: '0.9.0',
      }),
    ).toEqual({ fresh: false, reason: 'newer release tag v0.10.0' })
  })

  it('rejects when main package.json has a newer version even without a newer tag', () => {
    expect(
      checkReleaseFreshness({
        currentVersion: '0.2.0',
        tags: ['v0.2.0'],
        mainVersion: '0.3.0',
      }),
    ).toEqual({
      fresh: false,
      reason: 'newer main package version 0.3.0',
    })
  })

  it('rejects malformed stable versions', () => {
    expect(() =>
      checkReleaseFreshness({
        currentVersion: '0.2.0-beta.1',
        tags: [],
        mainVersion: '0.2.0',
      }),
    ).toThrow(/not a stable X\.Y\.Z version/)
    expect(() =>
      checkReleaseFreshness({
        currentVersion: '0.2.0',
        tags: [],
        mainVersion: 'bad',
      }),
    ).toThrow(/not a stable X\.Y\.Z version/)
  })

  it('reads main package.json through the GitHub API', async () => {
    const fetchImpl = fetchMainPackage('0.3.0')
    const version = await readMainPackageVersion({
      fetchImpl,
      apiUrl: 'https://api.github.com',
      repository: 'hypercerts-org/hypercerts-feed-service',
      token: 'test-token',
    })
    expect(version).toBe('0.3.0')
    expect(fetchImpl.calls[0]).toBe(
      'https://api.github.com/repos/hypercerts-org/hypercerts-feed-service/contents/package.json?ref=main',
    )
  })

  it('runs against real git tags and writes fresh=false for a newer release tag', async () => {
    const root = await createGitFixture('0.2.0', [
      'v0.1.0',
      'version-test',
      'v0.2.0-rc.1',
      'v0.3.0',
    ])
    try {
      const outputPath = join(root, 'github-output.txt')
      const fetchImpl = fetchMainPackage('0.2.0')
      const result = await runFreshnessCheck({
        repositoryRoot: root,
        fetchImpl,
        env: {
          GITHUB_API_URL: 'https://api.github.com',
          GITHUB_REPOSITORY: 'hypercerts-org/hypercerts-feed-service',
          GH_TOKEN: 'test-token',
          GITHUB_OUTPUT: outputPath,
        },
        log: () => undefined,
      })
      expect(result).toEqual({
        fresh: false,
        reason: 'newer release tag v0.3.0',
      })
      expect(await readFile(outputPath, 'utf8')).toBe('fresh=false\n')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('runs against real git tags and writes fresh=true when only older or ignored tags exist', async () => {
    const root = await createGitFixture('0.2.0', [
      'v0.1.0',
      'version-test',
      'v0.2.0-rc.1',
    ])
    try {
      const outputPath = join(root, 'github-output.txt')
      const result = await runFreshnessCheck({
        repositoryRoot: root,
        fetchImpl: fetchMainPackage('0.2.0'),
        env: {
          GITHUB_API_URL: 'https://api.github.com',
          GITHUB_REPOSITORY: 'hypercerts-org/hypercerts-feed-service',
          GH_TOKEN: 'test-token',
          GITHUB_OUTPUT: outputPath,
        },
        log: () => undefined,
      })
      expect(result).toEqual({ fresh: true, reason: '' })
      expect(await readFile(outputPath, 'utf8')).toBe('fresh=true\n')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
