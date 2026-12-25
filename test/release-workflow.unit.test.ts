import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'

const readOptionalFile = (path: string): string => {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return ''
  }
}

type JsonObject = Record<string, unknown>

const isJsonObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const parseJsonObject = (source: string): JsonObject => {
  const value: unknown = JSON.parse(source)
  if (!isJsonObject(value)) throw new Error('Expected a JSON object')
  return value
}

const objectAt = (value: JsonObject, key: string): JsonObject => {
  const child = value[key]
  if (!isJsonObject(child)) throw new Error(`Expected ${key} to be an object`)
  return child
}

const packageJson = parseJsonObject(readFileSync('package.json', 'utf8'))
const changesetsConfig = (() => {
  const source = readOptionalFile('.changeset/config.json')
  return source === '' ? {} : parseJsonObject(source)
})()
const ciWorkflow = readOptionalFile('.github/workflows/ci.yml')
const releaseWorkflow = readOptionalFile('.github/workflows/release.yml')

const workflowStep = (source: string, name: string): string => {
  const marker = `      - name: ${name}\n`
  const start = source.indexOf(marker)
  if (start === -1) return ''
  const next = source.indexOf('\n      - name:', start + marker.length)
  return source.slice(start, next === -1 ? undefined : next)
}

describe('release workflow', () => {
  test('configures Changesets for private GitHub releases from main', () => {
    expect(packageJson.name).toBe('@hypercerts/views-service')
    expect(packageJson.private).toBe(true)
    expect(objectAt(packageJson, 'engines').node).toBe('>=22.19.0')
    const scripts = objectAt(packageJson, 'scripts')
    expect(scripts.changeset).toBe('changeset')
    expect(scripts['changeset:empty']).toBe('changeset --empty')
    expect(scripts['changeset:status']).toBe('changeset status')
    expect(scripts['version:packages']).toBe(
      'changeset version && npm install --package-lock-only --ignore-scripts',
    )
    expect(changesetsConfig).toMatchObject({
      baseBranch: 'main',
      changelog: [
        '@changesets/changelog-github',
        { repo: 'hypercerts-org/views-service' },
      ],
      privatePackages: { version: true, tag: true },
    })
  })

  test('allows omission and validates Changeset fragments when present', () => {
    expect(ciWorkflow).toMatch(/^ {2}workflow_dispatch:/m)
    expect(workflowStep(ciWorkflow, 'Validate changesets when present'))
      .toBe(`      - name: Validate changesets when present
        if: github.event_name == 'pull_request'
        env:
          BASE_SHA: \${{ github.event.pull_request.base.sha }}
          HEAD_SHA: \${{ github.event.pull_request.head.sha }}
        run: |
          set -euo pipefail
          changeset_files="$(git diff --name-only --diff-filter=ACMR "$BASE_SHA...$HEAD_SHA" -- '.changeset/*.md' ':!.changeset/README.md')"
          if [ -n "$changeset_files" ]; then
            npm run changeset:status -- --since "$BASE_SHA"
          fi
`)
    expect(ciWorkflow).not.toContain('This pull request needs a changeset')
  })

  test('uses the repository token to create an approval-gated Release pull request', () => {
    expect(releaseWorkflow).toContain('branches: [main]')
    expect(releaseWorkflow).toContain('changesets/action/version@')
    expect(releaseWorkflow).toContain(
      'github-token: ${{ secrets.GITHUB_TOKEN }}',
    )
    expect(releaseWorkflow).toContain('pr-base-branch: main')
    expect(releaseWorkflow).toContain(
      "github.event.pull_request.head.ref == 'changeset-release/main'",
    )
    expect(releaseWorkflow).toContain(
      'github.event.pull_request.head.repo.full_name == github.repository',
    )
  })

  test('disables implicit install scripts in CI and explicitly rebuilds esbuild', () => {
    expect(ciWorkflow).toContain('run: npm ci --ignore-scripts')
    expect(ciWorkflow).toContain('run: npm rebuild esbuild')
    expect(ciWorkflow).not.toMatch(/^\s+run: npm ci\s*$/m)
  })

  test('validates the exact merged release commit against disposable PostgreSQL before publishing', () => {
    expect(releaseWorkflow).toContain(
      'ref: ${{ github.event.pull_request.merge_commit_sha }}',
    )
    expect(releaseWorkflow).toContain('image: postgres:16-alpine')
    expect(releaseWorkflow).toContain(
      'TEST_DATABASE_URL: postgresql://postgres:postgres@127.0.0.1:5432/views_service_test',
    )
    expect(releaseWorkflow).toMatch(/run: npm run check\s/)
    expect(releaseWorkflow).toMatch(/run: npm test\s/)
    expect(releaseWorkflow).toMatch(/run: npm run test:integration\s/)
    expect(releaseWorkflow).toMatch(/run: npm run build\s/)
    expect(releaseWorkflow).toContain('npm rebuild esbuild')
  })

  test('hardens release dependencies and publishes only tags and GitHub Releases', () => {
    expect(releaseWorkflow).not.toMatch(/uses: [^\n]+@v\d/)
    expect(releaseWorkflow).not.toMatch(/\bnpx\b/)
    expect(releaseWorkflow.match(/^\s+run: npm ci.*$/gm)).toEqual([
      '        run: npm ci --ignore-scripts',
      '        run: npm ci --ignore-scripts',
      '        run: npm ci --ignore-scripts',
    ])
    expect(releaseWorkflow).toContain('create-github-releases: true')
    expect(releaseWorkflow).toContain('push-git-tags: true')
    expect(releaseWorkflow).not.toMatch(/^\s+run: npm publish/m)
  })

  test('publishes org.hypercerts.view.* Lexicons only for unreleased fresh versions, before tagging', () => {
    expect(releaseWorkflow).toContain('environment: Release')
    expect(releaseWorkflow).toContain('group: release-publish')
    expect(releaseWorkflow).toContain('queue: max')
    expect(releaseWorkflow).toContain('fetch-tags: true')
    expect(releaseWorkflow).not.toContain('npm run lint:config')
    const freshnessStep = workflowStep(
      releaseWorkflow,
      'Check Lexicon publication freshness',
    )
    expect(freshnessStep).toContain('id: lexicon-freshness')
    expect(freshnessStep).toContain(
      'run: node scripts/check-release-freshness.mjs',
    )
    expect(freshnessStep).toContain('GITHUB_API_URL: ${{ github.api_url }}')
    expect(freshnessStep).toContain(
      'GITHUB_REPOSITORY: ${{ github.repository }}',
    )
    expect(
      workflowStep(releaseWorkflow, 'Publish org.hypercerts.view.* Lexicons'),
    ).toBe(`      - name: Publish org.hypercerts.view.* Lexicons
        # Skipped for released versions or when a newer release exists.
        if: steps.preflight.outputs.publish == 'true' && steps.lexicon-freshness.outputs.fresh == 'true'
        env:
          HYPERCERTS_VIEW_LEXICON_APP_PASSWORD: \${{ secrets.HYPERCERTS_VIEW_LEXICON_APP_PASSWORD }}
        run: node scripts/publish-lexicons.mjs publish

      # The package is private, so Changesets emits a tag-only release and does
      # not run npm publish. This action creates the tag and GitHub Release.`)
    const positions = [
      'run: npm run build',
      'name: Check existing tag and GitHub Release',
      'name: Check Lexicon publication freshness',
      'name: Publish org.hypercerts.view.* Lexicons',
      'name: Create tag and GitHub Release',
    ].map((marker) => releaseWorkflow.indexOf(marker))
    expect(positions).not.toContain(-1)
    expect(positions).toEqual([...positions].sort((a, b) => a - b))
  })
})
