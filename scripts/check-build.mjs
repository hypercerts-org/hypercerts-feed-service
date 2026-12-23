import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { discoverViewLexicons } from './view-lexicon-discovery.mjs'

const repositoryRoot = fileURLToPath(new URL('..', import.meta.url))

await import(new URL('../dist/src/api/get-feed-skeleton.js', import.meta.url))
await import(new URL('../dist/src/api/get-feed.js', import.meta.url))
await import(
  new URL('../dist/src/api/view-get-feed-skeleton.js', import.meta.url)
)
await import(new URL('../dist/src/api/view-get-feed.js', import.meta.url))
await import(new URL('../dist/src/api/view-describe-views.js', import.meta.url))
await import(new URL('../dist/src/api/view-procedure.js', import.meta.url))
await import(new URL('../dist/src/feed/query.js', import.meta.url))
await import(new URL('../dist/src/feed/maearth.js', import.meta.url))
await import(new URL('../dist/src/feed/registry.js', import.meta.url))
await import(new URL('../dist/src/feed/sql-feed.js', import.meta.url))
await import(new URL('../dist/src/hydration/identity.js', import.meta.url))
await import(new URL('../dist/src/hydration/service.js', import.meta.url))
await import(new URL('../dist/src/hydration/validation.js', import.meta.url))
await import(new URL('../dist/src/hydration/views.js', import.meta.url))
await import(new URL('../dist/src/views/actor-reader.js', import.meta.url))
await import(new URL('../dist/src/views/actor-views.js', import.meta.url))
await import(new URL('../dist/src/views/grouping.js', import.meta.url))
await import(new URL('../dist/src/views/item-view.js', import.meta.url))
await import(new URL('../dist/src/views/json-record.js', import.meta.url))
await import(new URL('../dist/src/views/params.js', import.meta.url))
await import(new URL('../dist/src/views/record-reader.js', import.meta.url))
await import(new URL('../dist/src/views/record-views.js', import.meta.url))
await import(new URL('../dist/src/views/refs.js', import.meta.url))
await import(new URL('../dist/src/views/registry.js', import.meta.url))
await import(new URL('../dist/src/views/request.js', import.meta.url))
await import(new URL('../dist/src/views/service.js', import.meta.url))
await import(new URL('../dist/src/views/sql-feed.js', import.meta.url))
await import(new URL('../dist/src/views/types.js', import.meta.url))
await import(new URL('../dist/src/views/view-types.js', import.meta.url))

const rejectingDatabase = {
  query: () =>
    Promise.reject(
      new Error(
        'Build smoke check must not query the database while constructing the view registry.',
      ),
    ),
}

const { feedFolders } = await discoverViewLexicons(repositoryRoot)
for (const folder of feedFolders) {
  const configModule = await import(
    pathToFileURL(
      join(repositoryRoot, 'dist', 'views', folder.feedName, 'config.js'),
    ).href
  )
  const createViewFeed = configModule.createViewFeed
  if (typeof createViewFeed !== 'function') {
    throw new Error(
      `View feed folder views/${folder.feedName} config.ts must export a createViewFeed(runtime, options) factory so the generated production registry can register it; add the named export and rerun the build.`,
    )
  }

  const feed = createViewFeed(
    { database: rejectingDatabase },
    { trustedQualityLabelerDids: [] },
  )
  if (typeof feed !== 'object' || feed === null) {
    throw new Error(
      `View feed folder views/${folder.feedName} createViewFeed must return a feed config object with string id and paramsType fields; return the configured feed from views/${folder.feedName}/config.ts.`,
    )
  }
  if (typeof feed.id !== 'string' || feed.id.length === 0) {
    throw new Error(
      `View feed folder views/${folder.feedName} builds feed id ${JSON.stringify(feed.id)}; feed ids must be non-empty strings equal to their folder name. Set the config feed id to ${JSON.stringify(folder.feedName)}.`,
    )
  }
  if (feed.id !== folder.feedName) {
    throw new Error(
      `View feed folder views/${folder.feedName} builds feed id ${JSON.stringify(feed.id)}; feed ids must equal their folder name. Rename the folder to ${JSON.stringify(feed.id)} or set the config feed id to ${JSON.stringify(folder.feedName)}.`,
    )
  }

  let lexicon
  try {
    lexicon = JSON.parse(
      await readFile(join(repositoryRoot, folder.lexiconPath), 'utf8'),
    )
  } catch (cause) {
    throw new Error(
      `Build smoke check could not read Lexicon ${folder.lexiconPath} for view feed folder views/${folder.feedName}; verify the file exists and contains valid JSON, then rerun the build.`,
      { cause },
    )
  }
  if (
    typeof lexicon !== 'object' ||
    lexicon === null ||
    Array.isArray(lexicon) ||
    typeof lexicon.id !== 'string' ||
    typeof lexicon.defs !== 'object' ||
    lexicon.defs === null ||
    Array.isArray(lexicon.defs)
  ) {
    throw new Error(
      `View feed Lexicon ${folder.lexiconPath} must declare a string id and an object defs map; correct the Lexicon before serving view feed requests.`,
    )
  }

  const expectedParamsPrefix = `${lexicon.id}#`
  if (typeof feed.paramsType !== 'string' || feed.paramsType.length === 0) {
    throw new Error(
      `View feed folder views/${folder.feedName} declares paramsType ${JSON.stringify(feed.paramsType)}; paramsType must be a non-empty string in the form <lexicon id>#<def> starting with ${JSON.stringify(expectedParamsPrefix)} from ${folder.lexiconPath}. Update the config paramsType or the feed Lexicon id.`,
    )
  }
  if (!feed.paramsType.startsWith(expectedParamsPrefix)) {
    throw new Error(
      `View feed folder views/${folder.feedName} declares paramsType ${JSON.stringify(feed.paramsType)}; paramsType must start with ${JSON.stringify(expectedParamsPrefix)} from ${folder.lexiconPath}. Update the config paramsType or the feed Lexicon id.`,
    )
  }
  const paramsDef = feed.paramsType.slice(expectedParamsPrefix.length)
  if (paramsDef.length === 0 || !Object.hasOwn(lexicon.defs, paramsDef)) {
    throw new Error(
      `View feed folder views/${folder.feedName} declares paramsType ${JSON.stringify(feed.paramsType)}, but def ${JSON.stringify(paramsDef)} is missing from ${folder.lexiconPath}; add the def to the feed Lexicon or correct paramsType.`,
    )
  }
}

const { createRegisteredViewRegistry } = await import(
  new URL('../dist/src/views/registered.js', import.meta.url)
)

const viewRegistry = createRegisteredViewRegistry(rejectingDatabase, {
  trustedQualityLabelerDids: [],
})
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
const expectedViewIds = feedFolders.map((folder) => folder.feedName)
if (
  viewIds.length !== expectedViewIds.length ||
  viewIds.some((viewId, index) => viewId !== expectedViewIds[index])
) {
  throw new Error(
    `Build smoke check found registered view feed ids ${JSON.stringify(viewIds)}, expected ${JSON.stringify(expectedViewIds)} in discovered folder order; regenerate the production registry with npm run codegen and ensure every views/<feed>/config.ts exports createViewFeed.`,
  )
}
