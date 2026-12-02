import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'

const moduleUrl = source => {
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } })
  return `data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`
}
const clothingUrl = moduleUrl(await readFile(new URL('../src/utils/storeClothing.ts', import.meta.url), 'utf8'))
const source = (await readFile(new URL('../src/utils/storeCatalog.ts', import.meta.url), 'utf8'))
  .replace("from './storeClothing'", `from '${clothingUrl}'`)
const { groupStoreProducts, clothingSizeLabel, reconcileStoreCart, storeProductLimit } = await import(moduleUrl(source))
const product = (id, name, sku, overrides = {}) => ({
  id, name, sku, category: 'clothing', tags: ['clothing'], description: null,
  priceCents: 2500, inventoryQuantity: 4, isPublic: true, isActive: true,
  sortOrder: 0, createdAt: '2026-11-28T15:00:00Z', updatedAt: '2026-11-28T15:00:00Z', ...overrides,
})
const equipment = (id, overrides = {}) => product(id, `Bottle ${id}`, `BOTTLE-${id}`, {
  category: 'equipment', tags: ['equipment'], ...overrides,
})

test('live color variants share one card while youth and adult sizes sort independently', () => {
  const products = [
    product(1, 'Vortex T-Shirt: Failed? (Red Youth XL)', 'VTX-TS-001-RED-YXL'),
    product(2, 'Vortex T-Shirt: Failed? (Red Adult XS)', 'VTX-TS-001-RED-AXS'),
    product(3, 'Vortex T-Shirt: Failed? (Red Youth XXS)', 'VTX-TS-001-RED-YXXS'),
    product(4, 'Vortex T-Shirt: Failed? (Navy Blue Youth S)', 'VTX-TS-001-NAVY-YS'),
    product(5, 'Vortex T-Shirt: Failed? (Red Youth M)', 'VTX-TS-001-RED-YM'),
  ]
  const original = structuredClone(products)
  const groups = groupStoreProducts(products)
  assert.equal(groups.length, 2)
  assert.equal(groups[0].name, 'Vortex T-Shirt: Failed? (Red)')
  assert.equal(groups[1].name, 'Vortex T-Shirt: Failed? (Navy Blue)')
  assert.equal(groups[0].sized, true)
  assert.deepEqual(groups[0].products.map(clothingSizeLabel), ['Youth XXS', 'Youth M', 'Youth XL', 'Adult XS'])
  assert.deepEqual(groups[0].products.map(({ id }) => id), [3, 5, 1, 2], 'each size retains its actual purchasable SKU id')
  assert.deepEqual(products, original, 'grouping and sorting leave catalog data intact')
})

test('identical display names in distinct SKU families remain separate products', () => {
  const products = [
    product(1, 'Training Shirt (Youth S)', 'SHIRT-001-YS'),
    product(2, 'Training Shirt (Youth M)', 'SHIRT-001-YM'),
    product(3, 'Training Shirt (Youth S)', 'SHIRT-002-YS'),
  ]
  const groups = groupStoreProducts(products)
  assert.equal(groups.length, 2)
  assert.notEqual(groups[0].key, groups[1].key)
  assert.deepEqual(groups.map(({ products }) => products.map(({ id }) => id)), [[1, 2], [3]])
})

test('inactive and private products are excluded before grouping and cannot introduce sizes', () => {
  const products = [
    product(1, 'Shirt (Youth XS)', 'SHIRT-YXS'),
    product(2, 'Shirt (Youth S)', 'SHIRT-YS', { isPublic: false }),
    product(3, 'Shirt (Youth M)', 'SHIRT-YM', { isActive: false }),
    equipment(4, { isPublic: false }),
    equipment(5),
  ]
  assert.deepEqual(groupStoreProducts(products).map(({ products }) => products.map(({ id }) => id)), [[1], [5]])
  assert.deepEqual(reconcileStoreCart({ 1: 1, 2: 1, 3: 1, 4: 1, 5: 1 }, products), { 1: 1, 5: 1 })
})

test('a matching legacy clothing parent is replaced by its actual sized SKUs', () => {
  const products = [
    product(10, 'Vortex Shirt (Red)', 'VORTEX-RED', { inventoryQuantity: 100 }),
    product(11, 'Vortex Shirt (Red Youth S)', 'VORTEX-RED-YS', { inventoryQuantity: 0 }),
    product(12, 'Vortex Shirt (Red Youth M)', 'VORTEX-RED-YM', { inventoryQuantity: 2 }),
  ]
  const groups = groupStoreProducts(products)
  assert.equal(groups.length, 1)
  assert.deepEqual(groups[0].products.map(({ id }) => id), [11, 12])
  assert.deepEqual(reconcileStoreCart({ 10: 2, 11: 1, 12: 3 }, products), { 12: 2 }, 'parent stock cannot substitute for sold-out or limited sizes')
})

test('unsized clothing stays visible for inquiries but never becomes a purchasable cart line', () => {
  const unsized = product(1, 'Vortex Warmup Bottoms', 'VTX-WU-BOTTOM', { inventoryQuantity: null })
  const [item] = groupStoreProducts([unsized])
  assert.equal(item.clothing, true)
  assert.equal(item.sized, false)
  assert.equal(clothingSizeLabel(unsized), null)
  assert.deepEqual(item.products, [unsized])
  assert.deepEqual(reconcileStoreCart({ 1: 3 }, [unsized]), {})
})

test('cart reconciliation clamps to real stock and the order limit, and removes vanished IDs', () => {
  const products = [
    product(1, 'Shirt (Adult M)', 'SHIRT-AM', { inventoryQuantity: 2 }),
    equipment(2, { inventoryQuantity: 45 }),
    equipment(3, { inventoryQuantity: 0 }),
    equipment(4, { inventoryQuantity: null }),
  ]
  const cart = { 1: 5, 2: 25, 3: 1, 4: 30, 999: 2 }
  assert.deepEqual(reconcileStoreCart(cart, products), { 1: 2, 2: 20, 4: 20 })
  assert.deepEqual(cart, { 1: 5, 2: 25, 3: 1, 4: 30, 999: 2 }, 'the saved cart input is not mutated')
  assert.equal(storeProductLimit(equipment(5, { inventoryQuantity: -1 })), 0)
})

test('catalog grouping retains sold-out sizes without inventing other size options', () => {
  const small = product(1, 'Shirt (Youth S)', 'SHIRT-YS', { inventoryQuantity: 0 })
  const large = product(2, 'Shirt (Youth L)', 'SHIRT-YL', { inventoryQuantity: 1 })
  const [group] = groupStoreProducts([large, small])
  assert.deepEqual(group.products.map(clothingSizeLabel), ['Youth S', 'Youth L'])
  assert.deepEqual(group.products.map(storeProductLimit), [0, 1])
  assert.deepEqual(reconcileStoreCart({ 1: 1, 2: 1 }, [large, small]), { 2: 1 })
})
