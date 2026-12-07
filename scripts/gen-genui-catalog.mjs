// Generates internal/server/genui_catalog_prompt.txt from the frontend GenUI
// catalog (src/features/genui/catalog.ts), so the Go backend can embed the
// exact component vocabulary the frontend renderer will draw. Run after
// changing the catalog: `pnpm genui:prompt`.
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const { genuiCatalog, genuiCustomRules } = await import(
  join(root, 'src/features/genui/catalog.ts')
)

const prompt = genuiCatalog.prompt({
  mode: 'inline',
  customRules: genuiCustomRules,
})

if (!prompt || prompt.length < 200) {
  throw new Error(
    'Generated GenUI catalog prompt looks empty — check the catalog import',
  )
}

const target = join(root, 'internal/server/genui_catalog_prompt.txt')
writeFileSync(target, `${prompt.trim()}\n`)
console.log(`wrote ${target} (${prompt.length} bytes)`)
