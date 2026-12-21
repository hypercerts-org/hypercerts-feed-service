import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import {
  access,
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  discoverViewLexicons,
  lexiconStagingPath,
} from './view-lexicon-discovery.mjs'

const require = createRequire(import.meta.url)
const repositoryRoot = fileURLToPath(new URL('..', import.meta.url))
const hypercertsPackageRoot = dirname(
  require.resolve('@hypercerts-org/lexicon/package.json'),
)
const lexPackageRoot = dirname(dirname(require.resolve('@atproto/lex')))
const stagingRoot = await mkdtemp(join(tmpdir(), 'hypercerts-feed-lexicons-'))
const stagedLexicons = join(stagingRoot, 'lexicons')

const pathExists = async (path) => {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

try {
  const { feedLexicons, feedFolders, sharedViewLexicons } =
    await discoverViewLexicons(repositoryRoot)
  if (sharedViewLexicons.length === 0 || feedFolders.length === 0) {
    throw new Error(
      `Expected shared view Lexicons under lexicons/org/hypercerts/view and at least one feed folder under views/<feed>; found ${String(sharedViewLexicons.length)} shared Lexicons and ${String(feedFolders.length)} feed folders.`,
    )
  }

  await cp(join(repositoryRoot, 'lexicons'), stagedLexicons, {
    recursive: true,
  })

  // Stage per-feed view Lexicons by their declared id so generated modules
  // land under src/lexicons/org/hypercerts/view with the shared view contract.
  for (const lexicon of feedLexicons) {
    const relativePath = lexiconStagingPath(lexicon.id)
    const destination = join(stagedLexicons, ...relativePath.split('/'))
    if (await pathExists(destination)) {
      throw new Error(
        `Duplicate Lexicon id ${JSON.stringify(lexicon.id)} in ${lexicon.path}; a staged Lexicon already occupies ${relativePath}. Rename or remove the conflicting Lexicon before running codegen.`,
      )
    }
    await mkdir(dirname(destination), { recursive: true })
    await copyFile(join(repositoryRoot, lexicon.path), destination)
  }

  // lex build resolves refs from one directory. Stage only the exact published
  // Hypercerts definitions referenced by the feed wire contract.
  const hypercertsDefs = JSON.parse(
    await readFile(
      join(hypercertsPackageRoot, 'lexicons/org/hypercerts/defs.json'),
      'utf8',
    ),
  )
  const requiredHypercertDefs = ['uri', 'smallBlob', 'smallImage', 'largeImage']
  if (
    hypercertsDefs.lexicon !== 1 ||
    hypercertsDefs.id !== 'org.hypercerts.defs' ||
    requiredHypercertDefs.some(
      (name) => hypercertsDefs.defs?.[name] === undefined,
    )
  ) {
    throw new Error(
      'The installed @hypercerts-org/lexicon package does not expose the org.hypercerts.defs image and blob definitions required by the feed contract; verify the pinned package version before regenerating feed schemas.',
    )
  }
  const destination = join(stagedLexicons, 'org/hypercerts/defs.json')
  await mkdir(dirname(destination), { recursive: true })
  await writeFile(
    destination,
    `${JSON.stringify(
      {
        lexicon: hypercertsDefs.lexicon,
        id: hypercertsDefs.id,
        defs: Object.fromEntries(
          requiredHypercertDefs.map((name) => [
            name,
            hypercertsDefs.defs[name],
          ]),
        ),
      },
      null,
      2,
    )}\n`,
  )

  execFileSync(
    process.execPath,
    [
      join(lexPackageRoot, 'bin', 'lex'),
      'build',
      '--lexicons',
      stagedLexicons,
      '--out',
      join(repositoryRoot, 'src/lexicons'),
      '--clear',
      '--indexFile',
    ],
    { stdio: 'inherit' },
  )
  execFileSync(
    process.execPath,
    [join(repositoryRoot, 'scripts/fix-generated-feed-defs.mjs')],
    { stdio: 'inherit' },
  )
} finally {
  await rm(stagingRoot, { recursive: true, force: true })
}
