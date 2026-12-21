import { access, readdir, readFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'

const REQUIRED_FEED_FILES = ['config.ts', 'query.sql', 'lexicon.json']
const VIEW_LEXICON_ID_PREFIX = 'org.hypercerts.view.'
const FEED_FOLDER_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

const relativePath = (repositoryRoot, path) =>
  relative(repositoryRoot, path).split(sep).join('/')

const parseLexicon = async (repositoryRoot, path) => {
  const displayPath = relativePath(repositoryRoot, path)
  let source
  try {
    source = await readFile(path, 'utf8')
  } catch (cause) {
    throw new Error(
      `Unable to read Lexicon file ${displayPath}; verify the file exists and is readable before running codegen.`,
      { cause },
    )
  }

  let value
  try {
    value = JSON.parse(source)
  } catch (cause) {
    throw new Error(
      `Lexicon file ${displayPath} is not valid JSON; correct the JSON syntax before running codegen.`,
      { cause },
    )
  }

  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value) ||
    value.lexicon !== 1 ||
    typeof value.id !== 'string' ||
    value.id.length === 0
  ) {
    throw new Error(
      `Lexicon file ${displayPath} must declare lexicon 1 and a non-empty string id; correct the document before running codegen.`,
    )
  }

  return { path: displayPath, id: value.id, document: value }
}

const camelCaseFeedName = (feedName) =>
  feedName
    .split('-')
    .map((segment, index) =>
      index === 0
        ? segment
        : `${segment.charAt(0).toUpperCase()}${segment.slice(1)}`,
    )
    .join('')

/** Canonical feed Lexicon id for a kebab-case feed folder name. */
export const feedLexiconId = (feedName) =>
  `${VIEW_LEXICON_ID_PREFIX}${camelCaseFeedName(feedName)}`

const readDirectory = async (repositoryRoot, path, label) => {
  try {
    return await readdir(path, { withFileTypes: true })
  } catch (cause) {
    throw new Error(
      `Unable to read ${label} directory ${relativePath(repositoryRoot, path)}; create it and add the required view files before running codegen.`,
      { cause },
    )
  }
}

const ensureRequiredFeedFiles = async (
  repositoryRoot,
  feedDirectory,
  feedName,
) => {
  for (const fileName of REQUIRED_FEED_FILES) {
    const path = join(feedDirectory, fileName)
    try {
      await access(path)
    } catch (cause) {
      throw new Error(
        `View feed folder views/${feedName} is missing ${fileName}; every feed folder must contain config.ts, query.sql, and lexicon.json.`,
        { cause },
      )
    }
  }
}

/**
 * Discovers shared and per-feed view Lexicons, validates every feed folder,
 * and rejects duplicate Lexicon ids across all discovered files.
 */
export const discoverViewLexicons = async (repositoryRoot) => {
  const sharedDirectory = join(
    repositoryRoot,
    'lexicons',
    'org',
    'hypercerts',
    'view',
  )
  const sharedEntries = await readDirectory(
    repositoryRoot,
    sharedDirectory,
    'shared view Lexicon',
  )
  const seenIds = new Map()
  const sharedViewLexicons = []

  const sharedFiles = sharedEntries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => entry.name)
    .sort()

  for (const fileName of sharedFiles) {
    const path = join(sharedDirectory, fileName)
    const lexicon = await parseLexicon(repositoryRoot, path)
    const expectedId = `org.hypercerts.view.${fileName.slice(0, -'.json'.length)}`
    if (lexicon.id !== expectedId) {
      throw new Error(
        `Shared view Lexicon file ${lexicon.path} declares id ${JSON.stringify(lexicon.id)}, but its path requires ${JSON.stringify(expectedId)}; keep Lexicon ids aligned with their file paths.`,
      )
    }
    const duplicate = seenIds.get(lexicon.id)
    if (duplicate !== undefined) {
      throw new Error(
        `Duplicate Lexicon id ${JSON.stringify(lexicon.id)} in ${duplicate} and ${lexicon.path}; each Lexicon id must be declared exactly once across shared and per-feed Lexicon files.`,
      )
    }
    seenIds.set(lexicon.id, lexicon.path)
    sharedViewLexicons.push(lexicon)
  }

  const viewsDirectory = join(repositoryRoot, 'views')
  const viewEntries = await readDirectory(
    repositoryRoot,
    viewsDirectory,
    'view feed',
  )
  const feedLexicons = []
  const feedFolders = []
  const feedNames = viewEntries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()

  for (const feedName of feedNames) {
    if (!FEED_FOLDER_PATTERN.test(feedName)) {
      throw new Error(
        `View feed folder views/${feedName} is not kebab-case; rename it to lowercase words separated by single hyphens (for example certified-network) before running codegen.`,
      )
    }
    const feedDirectory = join(viewsDirectory, feedName)
    await ensureRequiredFeedFiles(repositoryRoot, feedDirectory, feedName)
    const lexiconsDirectory = join(feedDirectory, 'lexicon.json')
    const lexicon = await parseLexicon(repositoryRoot, lexiconsDirectory)
    const expectedId = feedLexiconId(feedName)
    if (lexicon.id !== expectedId) {
      throw new Error(
        `View feed folder views/${feedName} declares Lexicon id ${JSON.stringify(lexicon.id)}, but its folder name requires ${JSON.stringify(expectedId)}; set views/${feedName}/lexicon.json id to ${JSON.stringify(expectedId)} or rename the folder to match the id.`,
      )
    }
    const duplicate = seenIds.get(lexicon.id)
    if (duplicate !== undefined) {
      throw new Error(
        `Duplicate Lexicon id ${JSON.stringify(lexicon.id)} in ${duplicate} and ${lexicon.path}; each Lexicon id must be declared exactly once across shared and per-feed Lexicon files.`,
      )
    }
    seenIds.set(lexicon.id, lexicon.path)
    feedLexicons.push({ feedName, ...lexicon })
    feedFolders.push({
      feedName,
      configPath: `views/${feedName}/config.ts`,
      queryPath: `views/${feedName}/query.sql`,
      lexiconPath: lexicon.path,
    })
  }

  return { sharedViewLexicons, feedLexicons, feedFolders }
}

/** Relative path under a Lexicon staging root derived from a Lexicon id. */
export const lexiconStagingPath = (id) => `${id.replaceAll('.', '/')}.json`
