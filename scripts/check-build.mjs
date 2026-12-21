import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { discoverViewLexicons } from './view-lexicon-discovery.mjs'

const repositoryRoot = fileURLToPath(new URL('..', import.meta.url))

await import(new URL('../dist/src/api/get-feed-skeleton.js', import.meta.url))
await import(new URL('../dist/src/api/get-feed.js', import.meta.url))
await import(new URL('../dist/src/feed/query.js', import.meta.url))
await import(new URL('../dist/src/feed/maearth.js', import.meta.url))
await import(new URL('../dist/src/feed/registry.js', import.meta.url))
await import(new URL('../dist/src/feed/sql-feed.js', import.meta.url))
await import(new URL('../dist/src/hydration/identity.js', import.meta.url))
await import(new URL('../dist/src/hydration/service.js', import.meta.url))
await import(new URL('../dist/src/hydration/validation.js', import.meta.url))
await import(new URL('../dist/src/hydration/views.js', import.meta.url))
await import(new URL('../dist/src/views/registry.js', import.meta.url))
await import(new URL('../dist/src/views/sql-feed.js', import.meta.url))

const { feedFolders } = await discoverViewLexicons(repositoryRoot)
for (const folder of feedFolders) {
  await import(
    pathToFileURL(
      join(repositoryRoot, 'dist', 'views', folder.feedName, 'config.js'),
    ).href
  )
}

const { createRegisteredViewRegistry } = await import(
  new URL('../dist/src/views/registered.js', import.meta.url)
)

const viewRegistry = createRegisteredViewRegistry(
  {
    query: () =>
      Promise.reject(
        new Error(
          'Build smoke check must not query the database while constructing the view registry.',
        ),
      ),
  },
  { trustedQualityLabelerDids: [] },
)
const viewIds = viewRegistry.describeViews().views.map((view) => view.id)
if (viewIds.length === 0) {
  throw new Error(
    'Build smoke check found no registered view feeds; register at least one view feed before serving describeViews.',
  )
}
if (new Set(viewIds).size !== viewIds.length) {
  throw new Error(
    `Build smoke check found duplicate registered view feed ids ${JSON.stringify(viewIds)}; each view feed id must appear once in describeViews.`,
  )
}
