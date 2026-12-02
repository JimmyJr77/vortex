import type { StoreProduct } from './storeApi'
import { compareClothingSize, parseClothingProduct } from './storeClothing'

export interface StoreCatalogItem {
  key: string
  name: string
  products: StoreProduct[]
  clothing: boolean
  sized: boolean
}

export const isClothingProduct = (product: StoreProduct) => product.category === 'clothing' || product.tags?.includes('clothing') === true
export const storeProductLimit = (product: StoreProduct) => Math.min(20, Math.max(0, product.inventoryQuantity ?? 20))
export const clothingSizeLabel = (product: StoreProduct) => {
  const { group, size } = parseClothingProduct(product)
  return group && size ? `${group === 'youth' ? 'Youth' : 'Adult'} ${size}` : null
}

export function groupStoreProducts(products: StoreProduct[]): StoreCatalogItem[] {
  const groups = new Map<string, StoreCatalogItem>()
  const published = products.filter(product => product.isActive !== false && product.isPublic !== false)
  for (const product of published) {
    const clothing = isClothingProduct(product)
    const parsed = parseClothingProduct(product)
    const sized = clothing && parsed.size != null && parsed.group != null
    // The SKU family keeps distinct styles apart, even when their display names match.
    const key = sized ? JSON.stringify(['clothing', parsed.baseSku, parsed.baseName]) : `product:${product.id}`
    const existing = groups.get(key)
    if (existing) existing.products.push(product)
    else groups.set(key, { key, name: sized ? parsed.baseName : product.name, products: [product], clothing, sized })
  }
  return [...groups.values()].filter(item => {
    if (!item.clothing || item.sized) return true
    const product = item.products[0]
    // Legacy parent stock is not a purchasable size when actual sized SKUs exist.
    return !groups.has(JSON.stringify(['clothing', product.sku, product.name]))
  }).map(item => ({ ...item, products: [...item.products].sort((a, b) => compareClothingSize(parseClothingProduct(a), parseClothingProduct(b))) }))
}

export function reconcileStoreCart(cart: Record<number, number>, products: StoreProduct[]) {
  const current = new Map(groupStoreProducts(products).flatMap(item => item.clothing && !item.sized ? [] : item.products.map(product => [product.id, product] as const)))
  const next: Record<number, number> = {}
  for (const [id, quantity] of Object.entries(cart)) {
    const product = current.get(Number(id))
    const available = product ? Math.min(quantity, storeProductLimit(product)) : 0
    if (available > 0) next[Number(id)] = available
  }
  return next
}
