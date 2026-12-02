import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'

const source = await readFile(new URL('../src/utils/storeClothing.ts', import.meta.url), 'utf8')
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext } })
const { parseClothingProduct, compareClothingSize } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`)
const product = (name, sku, overrides = {}) => ({ name, sku, category: 'clothing', tags: ['clothing'], ...overrides })

test('live clothing names retain their color and base SKU while separating youth sizing', () => {
  assert.deepEqual(parseClothingProduct(product('Vortex T-Shirt (Red Youth L)', 'VORTEX-RED-YL')), {
    baseName: 'Vortex T-Shirt (Red)', baseSku: 'VORTEX-RED', group: 'youth', size: 'L',
  })
  assert.deepEqual(parseClothingProduct(product('Vortex Warmup Top: Trileos (Youth XXS)', 'WARMUP-YXXS')), {
    baseName: 'Vortex Warmup Top: Trileos', baseSku: 'WARMUP', group: 'youth', size: 'XXS',
  })
})

test('multiword colors and distinct SKU families remain distinct', () => {
  const red = parseClothingProduct(product('Training Shirt (Deep Red Adult M)', 'SHIRT-RED-AM'))
  const blue = parseClothingProduct(product('Training Shirt (Navy Blue Adult M)', 'SHIRT-BLUE-AM'))
  assert.equal(red.baseName, 'Training Shirt (Deep Red)')
  assert.equal(blue.baseName, 'Training Shirt (Navy Blue)')
  assert.notEqual(red.baseSku, blue.baseSku)
  const secondRed = parseClothingProduct(product('Training Shirt (Deep Red Adult M)', 'OTHER-RED-AM'))
  assert.notEqual(red.baseSku, secondRed.baseSku, 'identical display names do not erase separate SKU families')
})

test('category and tag clothing records both support existing suffixes', () => {
  assert.deepEqual(parseClothingProduct(product('Shirt', 'SHIRT-YXS', { tags: [] })), {
    baseName: 'Shirt', baseSku: 'SHIRT', group: 'youth', size: 'XS',
  })
  assert.equal(parseClothingProduct(product('Shirt (Adult XXL)', 'SHIRT-AXXL', { category: 'other' })).size, 'XXL')
  assert.equal(parseClothingProduct(product('Shirt (Adult S)', 'SHIRT-AS', { tags: undefined })).group, 'adult')
})

test('unsized clothing and non-clothing products do not gain invented sizes', () => {
  for (const item of [product('Vortex shirt', 'SHIRT'), product('Water bottle (Youth M)', 'BOTTLE-YM', { category: 'equipment', tags: ['equipment'] })]) {
    assert.deepEqual(parseClothingProduct(item), { baseName: item.name, baseSku: item.sku, group: null, size: null })
  }
  assert.equal(parseClothingProduct(product('Shirt (Youth Medium)', 'SHIRT-MEDIUM')).size, null)
})

test('name-only sizing retains the full SKU and encoded SKU sizing takes precedence', () => {
  assert.deepEqual(parseClothingProduct(product('Shirt (Adult M)', 'UNIQUE-ITEM-17')), {
    baseName: 'Shirt', baseSku: 'UNIQUE-ITEM-17', group: 'adult', size: 'M',
  })
  assert.deepEqual(parseClothingProduct(product('Shirt (Youth M)', 'SHIRT-AL')), {
    baseName: 'Shirt', baseSku: 'SHIRT', group: 'adult', size: 'L',
  })
})

test('sorting keeps youth and adult sizes distinct and orders sizes rather than alphabetically', () => {
  const items = [
    product('Shirt (Adult XS)', 'SHIRT-AXS'), product('Shirt (Youth XL)', 'SHIRT-YXL'),
    product('Shirt (Youth XXS)', 'SHIRT-YXXS'), product('Shirt (Youth M)', 'SHIRT-YM'),
    product('Shirt (Adult XXXL)', 'SHIRT-AXXXL'),
  ]
  assert.deepEqual(items.map(parseClothingProduct).sort(compareClothingSize).map(({ group, size }) => `${group} ${size}`), [
    'youth XXS', 'youth M', 'youth XL', 'adult XS', 'adult XXXL',
  ])
})
