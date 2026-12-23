import { copyFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { discoverViewLexicons } from './view-lexicon-discovery.mjs'

const repositoryRoot = fileURLToPath(new URL('..', import.meta.url))

const copySql = async (sourcePath, destinationPath) => {
  await mkdir(join(destinationPath, '..'), { recursive: true })
  await copyFile(
    join(repositoryRoot, sourcePath),
    join(repositoryRoot, destinationPath),
  )
}

await copySql('src/feed/feed-query.sql', 'dist/src/feed/feed-query.sql')
await copySql('src/feed/maearth-query.sql', 'dist/src/feed/maearth-query.sql')

const { feedFolders } = await discoverViewLexicons(repositoryRoot)
for (const folder of feedFolders) {
  await copySql(
    folder.queryPath,
    join('dist', 'views', folder.feedName, 'query.sql'),
  )
}
