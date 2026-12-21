import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  discoverViewLexicons,
  feedLexiconId,
  lexiconStagingPath,
} from '../scripts/view-lexicon-discovery.mjs'

const writeJson = async (
  path: string,
  value: Readonly<Record<string, unknown>>,
): Promise<void> => {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`)
}

const writeFeed = async (
  root: string,
  folder: string,
  lexiconId: string,
): Promise<void> => {
  const feedDirectory = join(root, 'views', folder)
  await mkdir(feedDirectory, { recursive: true })
  await writeFile(join(feedDirectory, 'config.ts'), 'export {}\n')
  await writeFile(join(feedDirectory, 'query.sql'), 'SELECT 1\n')
  await writeJson(join(feedDirectory, 'lexicon.json'), {
    lexicon: 1,
    id: lexiconId,
    defs: {},
  })
}

const withFixture = async (
  action: (root: string) => Promise<void>,
): Promise<void> => {
  const root = await mkdtemp(join(tmpdir(), 'views-lexicon-discovery-'))
  try {
    await writeJson(join(root, 'lexicons/org/hypercerts/view/defs.json'), {
      lexicon: 1,
      id: 'org.hypercerts.view.defs',
      defs: {},
    })
    await writeFeed(
      root,
      'certified-network',
      'org.hypercerts.view.certifiedNetwork',
    )
    await writeFeed(
      root,
      'following-activity',
      'org.hypercerts.view.followingActivity',
    )
    await action(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

describe('view Lexicon discovery', () => {
  it('derives camelCase Lexicon ids from kebab-case feed folders', () => {
    expect(feedLexiconId('certified-network')).toBe(
      'org.hypercerts.view.certifiedNetwork',
    )
    expect(feedLexiconId('following-activity')).toBe(
      'org.hypercerts.view.followingActivity',
    )
  })

  it('discovers shared and per-feed Lexicons in feed-folder order', async () => {
    await withFixture(async (root) => {
      const discovered = await discoverViewLexicons(root)

      expect(discovered.sharedViewLexicons.map((entry) => entry.id)).toEqual([
        'org.hypercerts.view.defs',
      ])
      expect(discovered.feedLexicons).toEqual([
        expect.objectContaining({
          feedName: 'certified-network',
          id: 'org.hypercerts.view.certifiedNetwork',
          path: 'views/certified-network/lexicon.json',
        }),
        expect.objectContaining({
          feedName: 'following-activity',
          id: 'org.hypercerts.view.followingActivity',
          path: 'views/following-activity/lexicon.json',
        }),
      ])
      expect(discovered.feedFolders).toEqual([
        {
          feedName: 'certified-network',
          configPath: 'views/certified-network/config.ts',
          queryPath: 'views/certified-network/query.sql',
          lexiconPath: 'views/certified-network/lexicon.json',
        },
        {
          feedName: 'following-activity',
          configPath: 'views/following-activity/config.ts',
          queryPath: 'views/following-activity/query.sql',
          lexiconPath: 'views/following-activity/lexicon.json',
        },
      ])
      expect(lexiconStagingPath('org.hypercerts.view.certifiedNetwork')).toBe(
        'org/hypercerts/view/certifiedNetwork.json',
      )
    })
  })

  it('discovers arbitrary additional feed folders without build-script edits', async () => {
    await withFixture(async (root) => {
      await writeFeed(root, 'third-feed', 'org.hypercerts.view.thirdFeed')

      const discovered = await discoverViewLexicons(root)
      expect(discovered.feedFolders.map((folder) => folder.feedName)).toEqual([
        'certified-network',
        'following-activity',
        'third-feed',
      ])
      expect(discovered.feedLexicons.map((entry) => entry.id)).toContain(
        'org.hypercerts.view.thirdFeed',
      )
    })
  })

  it('keeps the dev watcher on a generic view SQL glob', () => {
    const packageJson: unknown = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    )
    if (
      typeof packageJson !== 'object' ||
      packageJson === null ||
      !('scripts' in packageJson) ||
      typeof packageJson.scripts !== 'object' ||
      packageJson.scripts === null ||
      !('dev' in packageJson.scripts) ||
      typeof packageJson.scripts.dev !== 'string'
    ) {
      throw new Error('Expected package.json scripts.dev')
    }
    const devScript = packageJson.scripts.dev
    expect(devScript).toContain('--include "views/*/query.sql"')
    expect(devScript).not.toContain('certified-network')
    expect(devScript).not.toContain('following-activity')
  })

  it('rejects duplicate Lexicon ids across feed folders', async () => {
    await withFixture(async (root) => {
      await writeFeed(
        root,
        'duplicate-feed-1',
        'org.hypercerts.view.duplicateFeed1',
      )
      await writeFeed(
        root,
        'duplicate-feed1',
        'org.hypercerts.view.duplicateFeed1',
      )

      await expect(discoverViewLexicons(root)).rejects.toThrow(
        /Duplicate Lexicon id "org\.hypercerts\.view\.duplicateFeed1" in views\/duplicate-feed-1\/lexicon\.json and views\/duplicate-feed1\/lexicon\.json/,
      )
    })
  })

  it('rejects a per-feed Lexicon that collides with a shared Lexicon id', async () => {
    await withFixture(async (root) => {
      await writeFeed(root, 'defs', 'org.hypercerts.view.defs')

      await expect(discoverViewLexicons(root)).rejects.toThrow(
        /Duplicate Lexicon id "org\.hypercerts\.view\.defs" in lexicons\/org\/hypercerts\/view\/defs\.json and views\/defs\/lexicon\.json/,
      )
    })
  })

  it('rejects a feed folder missing its required files', async () => {
    await withFixture(async (root) => {
      const feedDirectory = join(root, 'views/incomplete-feed')
      await mkdir(feedDirectory, { recursive: true })
      await writeFile(join(feedDirectory, 'config.ts'), 'export {}\n')
      await writeJson(join(feedDirectory, 'lexicon.json'), {
        lexicon: 1,
        id: 'org.hypercerts.view.incompleteFeed',
        defs: {},
      })

      await expect(discoverViewLexicons(root)).rejects.toThrow(
        /views\/incomplete-feed is missing query\.sql/,
      )
    })
  })

  it('rejects non-kebab-case feed folder names', async () => {
    await withFixture(async (root) => {
      await writeFeed(root, 'Bad_Folder', 'org.hypercerts.view.badFolder')

      await expect(discoverViewLexicons(root)).rejects.toThrow(
        /views\/Bad_Folder is not kebab-case/,
      )
    })
  })

  it('rejects a per-feed Lexicon id that does not match the folder-derived id', async () => {
    await withFixture(async (root) => {
      await writeFeed(root, 'wrong-namespace', 'app.maearth.view.following')

      await expect(discoverViewLexicons(root)).rejects.toThrow(
        /views\/wrong-namespace declares Lexicon id "app\.maearth\.view\.following", but its folder name requires "org\.hypercerts\.view\.wrongNamespace"/,
      )
    })
  })

  it('rejects interim feed folder and Lexicon id pairings', async () => {
    await withFixture(async (root) => {
      await writeFeed(root, 'maearth-following', 'org.hypercerts.view.maearth')

      await expect(discoverViewLexicons(root)).rejects.toThrow(
        /views\/maearth-following declares Lexicon id "org\.hypercerts\.view\.maearth", but its folder name requires "org\.hypercerts\.view\.maearthFollowing"/,
      )
    })
  })
})
