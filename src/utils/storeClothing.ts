import type { StoreProduct } from './storeApi'

export const YOUTH_CLOTHING_SIZES = ['XXS', 'XS', 'S', 'M', 'L', 'XL'] as const
export const ADULT_CLOTHING_SIZES = ['XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL'] as const
const CLOTHING_SIZE_SORT_ORDER = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL'] as const

export type ClothingSizeGroup = 'youth' | 'adult'
export type ParsedClothingProduct = {
  baseName: string
  baseSku: string
  group: ClothingSizeGroup | null
  size: string | null
}

export function clothingSizeRank(size: string | null) {
  if (!size) return CLOTHING_SIZE_SORT_ORDER.length
  const index = CLOTHING_SIZE_SORT_ORDER.indexOf(size.toUpperCase() as typeof CLOTHING_SIZE_SORT_ORDER[number])
  return index === -1 ? CLOTHING_SIZE_SORT_ORDER.length : index
}

function parseClothingSkuSuffix(sku: string) {
  const match = sku.match(/^(.+)-(Y|A)(XXS|XS|S|M|L|XL|XXL|XXXL)$/)
  if (!match) return null
  return {
    baseSku: match[1],
    group: match[2] === 'Y' ? 'youth' as const : 'adult' as const,
    size: match[3],
  }
}

/** Sizes are existing catalog products; parsing never creates stock or new variants. */
export function parseClothingProduct(
  product: Pick<StoreProduct, 'name' | 'sku' | 'category' | 'tags'>,
): ParsedClothingProduct {
  if (product.category !== 'clothing' && !product.tags?.includes('clothing')) {
    return { baseName: product.name, baseSku: product.sku, group: null, size: null }
  }

  const nameMatch = product.name.match(/^(.+?)\s+\((?:(.+?)\s+)?(Youth|Adult)\s+(XXS|XS|S|M|L|XL|XXL|XXXL)\)$/i)
  if (nameMatch) {
    const skuSuffix = parseClothingSkuSuffix(product.sku)
    return {
      baseName: nameMatch[2] ? `${nameMatch[1]} (${nameMatch[2]})` : nameMatch[1],
      baseSku: skuSuffix?.baseSku ?? product.sku,
      group: skuSuffix?.group ?? nameMatch[3].toLowerCase() as ClothingSizeGroup,
      size: skuSuffix?.size ?? nameMatch[4].toUpperCase(),
    }
  }

  const skuSuffix = parseClothingSkuSuffix(product.sku)
  if (skuSuffix) {
    return {
      baseName: product.name,
      baseSku: skuSuffix.baseSku,
      group: skuSuffix.group,
      size: skuSuffix.size,
    }
  }

  return { baseName: product.name, baseSku: product.sku, group: null, size: null }
}

export function compareClothingSize(left: ParsedClothingProduct, right: ParsedClothingProduct) {
  if (left.size == null && right.size == null) return 0
  if (left.size == null) return -1
  if (right.size == null) return 1
  if (left.group !== right.group) {
    if (left.group === 'youth') return -1
    if (right.group === 'youth') return 1
    if (left.group === 'adult') return -1
    if (right.group === 'adult') return 1
  }
  return clothingSizeRank(left.size) - clothingSizeRank(right.size)
}
