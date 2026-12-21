import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  discoverViewLexicons,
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
    await writeFeed(root, 'certified-network', 'org.hypercerts.view.certified')
    await writeFeed(root, 'maearth-following', 'org.hypercerts.view.maearth')
    await action(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

describe('view Lexicon discovery', () => {
  it('discovers shared and per-feed Lexicons in feed-folder order', async () => {
    await withFixture(async (root) => {
      const discovered = await discoverViewLexicons(root)

      expect(discovered.sharedViewLexicons.map((entry) => entry.id)).toEqual([
        'org.hypercerts.view.defs',
      ])
      expect(discovered.feedLexicons).toEqual([
        expect.objectContaining({
          feedName: 'certified-network',
          id: 'org.hypercerts.view.certified',
          path: 'views/certified-network/lexicon.json',
        }),
        expect.objectContaining({
          feedName: 'maearth-following',
          id: 'org.hypercerts.view.maearth',
          path: 'views/maearth-following/lexicon.json',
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
          feedName: 'maearth-following',
          configPath: 'views/maearth-following/config.ts',
          queryPath: 'views/maearth-following/query.sql',
          lexiconPath: 'views/maearth-following/lexicon.json',
        },
      ])
      expect(lexiconStagingPath('org.hypercerts.view.certified')).toBe(
        'org/hypercerts/view/certified.json',
      )
    })
  })

  it('discovers arbitrary additional feed folders without build-script edits', async () => {
    await withFixture(async (root) => {
      await writeFeed(root, 'third-feed', 'org.hypercerts.view.third')

      const discovered = await discoverViewLexicons(root)
      expect(discovered.feedFolders.map((folder) => folder.feedName)).toEqual([
        'certified-network',
        'maearth-following',
        'third-feed',
      ])
      expect(discovered.feedLexicons.map((entry) => entry.id)).toContain(
        'org.hypercerts.view.third',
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
    expect(devScript).not.toContain('maearth-following')
  })

  it('rejects duplicate Lexicon ids across shared and per-feed files', async () => {
    await withFixture(async (root) => {
      await writeFeed(
        root,
        'duplicate-certified',
        'org.hypercerts.view.certified',
      )

      await expect(discoverViewLexicons(root)).rejects.toThrow(
        /Duplicate Lexicon id "org\.hypercerts\.view\.certified" in views\/certified-network\/lexicon\.json and views\/duplicate-certified\/lexicon\.json/,
      )
    })
  })

  it('rejects a per-feed Lexicon that collides with a shared Lexicon id', async () => {
    await withFixture(async (root) => {
      await writeFeed(root, 'duplicate-shared', 'org.hypercerts.view.defs')

      await expect(discoverViewLexicons(root)).rejects.toThrow(
        /Duplicate Lexicon id "org\.hypercerts\.view\.defs"/,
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
        id: 'org.hypercerts.view.incomplete',
        defs: {},
      })

      await expect(discoverViewLexicons(root)).rejects.toThrow(
        /views\/incomplete-feed is missing query\.sql/,
      )
    })
  })

  it('rejects a per-feed Lexicon outside the org.hypercerts.view namespace', async () => {
    await withFixture(async (root) => {
      await writeFeed(root, 'wrong-namespace', 'app.maearth.view.following')

      await expect(discoverViewLexicons(root)).rejects.toThrow(
        /must use a valid id under org\.hypercerts\.view\./,
      )
    })
  })
})
