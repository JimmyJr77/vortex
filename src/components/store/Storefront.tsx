import { flushEvents, trackConfirmation, trackEvent } from '../../utils/analyticsClient'
import { getActiveConsent } from '../../utils/consent'
import { isStaffSession } from '../../utils/visitorId'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { Apple, ArrowDown, ArrowUpRight, Check, CreditCard, CupSoda, Dumbbell, Minus, PackageCheck, Plus, ReceiptText, Search, Shirt, ShoppingBag, Trash2, X } from 'lucide-react'
import { BUSINESS_NAP } from '../../config/contact'
import {
  checkoutMemberStoreOrder,
  fetchMemberStoreOrders,
  fetchMemberStoreProducts,
  fetchPublicStoreProducts,
  fetchStoreOrderConfirmation,
  type StoreCartLine,
  type StoreCategory,
  type StoreOrder,
  type StorePaymentMethod,
  type StoreProduct,
} from '../../utils/storeApi'
import { clothingSizeLabel, groupStoreProducts, reconcileStoreCart, storeProductLimit } from '../../utils/storeCatalog'
import './Storefront.css'

interface StorefrontProps {
  memberToken?: string | null
  onSignIn?: () => void
}

const pendingCheckoutKey = 'vortex:pending-store-order'
const savedCartKey = 'vortex:store-cart'
const categories = {
  clothing: { label: 'Clothing', icon: Shirt },
  equipment: { label: 'Equipment', icon: Dumbbell },
  food: { label: 'Food', icon: Apple },
  drink: { label: 'Drinks', icon: CupSoda },
  other: { label: 'Essentials', icon: ShoppingBag },
} satisfies Record<StoreCategory, { label: string; icon: typeof ShoppingBag }>

function readSavedCart(): Record<number, number> {
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(savedCartKey) ?? '{}')
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return {}
    return Object.fromEntries(Object.entries(saved).filter(([id, quantity]) =>
      Number.isSafeInteger(Number(id)) && Number(id) > 0 && Number.isSafeInteger(quantity) && Number(quantity) > 0))
  } catch { return {} }
}

const maximumQuantity = storeProductLimit
const availabilityUpdateMessage = 'Your cart was updated to match current availability. Please review your order.'

function QuantityControl({ product, quantity, onChange, disabled }: {
  product: StoreProduct; quantity: number; onChange: (quantity: number) => void; disabled: boolean
}) {
  return <div className="np-store-quantity" role="group" aria-label={`Quantity for ${product.name}`}>
    <button type="button" disabled={disabled} onClick={() => onChange(quantity - 1)} aria-label={`Remove ${product.name}`}><Minus size={16} aria-hidden="true" /></button>
    <span>{quantity}</span>
    <button type="button" disabled={disabled || quantity >= maximumQuantity(product)} onClick={() => onChange(quantity + 1)} aria-label={`Add ${product.name}`}><Plus size={16} aria-hidden="true" /></button>
  </div>
}

function clearPendingCheckout() {
  try { sessionStorage.removeItem(pendingCheckoutKey) } catch { /* storage can be unavailable */ }
}

const formatMoney = (cents: number) => `$${(cents / 100).toFixed(2)}`
const formatTags = (tags: StoreProduct['tags']) => tags
  .map((tag) => categories[tag].label)
  .join(' · ')

export default function Storefront({ memberToken = null, onSignIn }: StorefrontProps) {
  const { search } = useLocation()
  const [shopping, setShopping] = useState(() => ({
    products: [] as StoreProduct[], cart: readSavedCart(), availabilityNotice: '',
  }))
  const { products, cart, availabilityNotice } = shopping
  const [selectedSizes, setSelectedSizes] = useState<Record<string, number>>({})
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<StoreCategory | 'all'>('all')
  const [refresh, setRefresh] = useState(0)
  const [discountCode, setDiscountCode] = useState('')
  const [paymentMethod, setPaymentMethod] = useState<StorePaymentMethod>('card')
  const [loading, setLoading] = useState(true)
  const [checkoutLoading, setCheckoutLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [checkoutError, setCheckoutError] = useState<string | null>(null)
  const [confirmation, setConfirmation] = useState<StoreOrder | null>(null)
  const [orders, setOrders] = useState<StoreOrder[]>([])
  const [ordersLoading, setOrdersLoading] = useState(false)
  const [ordersError, setOrdersError] = useState(false)
  const [ordersRevision, setOrdersRevision] = useState(0)
  const [returnStatus, setReturnStatus] = useState<'checking' | 'confirmed' | 'pending' | 'unavailable'>('checking')
  const [confirmationRevision, setConfirmationRevision] = useState(0)
  const checkoutErrorRef = useRef<HTMLParagraphElement>(null)
  const checkoutReturn = new URLSearchParams(search).get('store')

  useEffect(() => {
    let active = true
    setLoading(true)
    setError(null)
    void (memberToken ? fetchMemberStoreProducts(memberToken) : fetchPublicStoreProducts()).then((items) => {
      if (!active) return
      setShopping(current => {
        const cart = reconcileStoreCart(current.cart, items)
        const adjusted = Object.keys(current.cart).some(id => current.cart[Number(id)] !== cart[Number(id)])
        return {
          products: items.filter(product => product.isActive !== false && product.isPublic !== false),
          cart,
          availabilityNotice: adjusted ? availabilityUpdateMessage : current.availabilityNotice,
        }
      })
    }).catch((cause: unknown) => {
      if (!active) return
      const message = cause instanceof Error ? cause.message : ''
      setError(message === 'Failed to fetch'
        ? 'The store is refreshing right now. Please try again in a moment.'
        : message || 'Could not load the store right now.')
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [memberToken, refresh])

  useEffect(() => {
    let lastRefresh = 0
    const refreshAvailability = () => {
      if (checkoutLoading || document.visibilityState !== 'visible' || Date.now() - lastRefresh < 1000) return
      lastRefresh = Date.now()
      setRefresh(value => value + 1)
    }
    window.addEventListener('focus', refreshAvailability)
    document.addEventListener('visibilitychange', refreshAvailability)
    return () => {
      window.removeEventListener('focus', refreshAvailability)
      document.removeEventListener('visibilitychange', refreshAvailability)
    }
  }, [checkoutLoading])

  useEffect(() => {
    let active = true
    setOrders([])
    setOrdersError(false)
    setOrdersLoading(Boolean(memberToken))
    if (!memberToken) return
    void fetchMemberStoreOrders(memberToken).then((items) => {
      if (active) setOrders(items)
    }).catch(() => { if (active) setOrdersError(true) })
      .finally(() => { if (active) setOrdersLoading(false) })
    return () => { active = false }
  }, [memberToken, ordersRevision])

  useEffect(() => {
    try {
      if (Object.keys(cart).length) sessionStorage.setItem(savedCartKey, JSON.stringify(cart))
      else sessionStorage.removeItem(savedCartKey)
    } catch { /* Shopping remains available when session storage is disabled. */ }
  }, [cart])

  useEffect(() => {
    if (checkoutError) checkoutErrorRef.current?.focus()
  }, [checkoutError])

  useEffect(() => {
    if (!memberToken) return
    const params = new URLSearchParams(search)
    if (params.get('store') === 'cancelled') return clearPendingCheckout()
    const sessionId = params.get('session_id')
    if (params.get('store') !== 'success' || !sessionId) return
    let orderId: number
    try { orderId = Number(sessionStorage.getItem(pendingCheckoutKey)) } catch { setReturnStatus('unavailable'); return }
    if (!Number.isSafeInteger(orderId) || orderId <= 0) { setReturnStatus('unavailable'); return }
    setReturnStatus('checking')

    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const cancel = () => {
      controller.abort()
      clearTimeout(timer)
    }
    const check = async (attempt: number) => {
      try {
        const { confirmed } = await fetchStoreOrderConfirmation(memberToken, orderId, sessionId, controller.signal)
        if (controller.signal.aborted) return
        if (confirmed) {
          setReturnStatus('confirmed')
          setShopping(current => ({ ...current, cart: {}, availabilityNotice: '' }))
          setRefresh(value => value + 1)
          setOrdersRevision(value => value + 1)
          if (getActiveConsent().analytics && !isStaffSession()) trackConfirmation('store_purchase', '/store', orderId)
          clearPendingCheckout()
          return
        }
        if (attempt < 2) timer = setTimeout(() => { void check(attempt + 1) }, 3000 * (attempt + 1))
        else setReturnStatus('pending')
      } catch {
        if (!controller.signal.aborted) setReturnStatus('pending')
      }
    }
    // The zero-delay timer also avoids an extra request from StrictMode's effect replay.
    timer = setTimeout(() => { void check(0) }, 0)
    return cancel
  }, [memberToken, confirmationRevision, search])

  const catalog = useMemo(() => groupStoreProducts(products), [products])
  const cartItems = useMemo(() => catalog.flatMap(item => item.clothing && !item.sized ? [] : item.products.flatMap(product => {
    const quantity = Math.min(cart[product.id] ?? 0, maximumQuantity(product))
    return quantity > 0 ? [{ product, quantity }] : []
  })), [catalog, cart])
  const subtotalCents = cartItems.reduce((sum, line) => sum + line.product.priceCents * line.quantity, 0)
  const itemCount = cartItems.reduce((sum, line) => sum + line.quantity, 0)
  const filteredProducts = catalog.filter(item => item.products.some(product => {
    const tags = product.tags?.length ? product.tags : [product.category]
    return (category === 'all' || tags.includes(category)) &&
      [item.name, product.name, product.sku, product.description, formatTags(tags)].join(' ').toLowerCase().includes(query.trim().toLowerCase())
  }))
  const availableCategories = (Object.keys(categories) as StoreCategory[])
    .filter(key => catalog.some(item => item.products.some(product => product.category === key || product.tags?.includes(key))))

  const updateQuantity = (product: StoreProduct, quantity: number) => {
    const next = Math.max(0, Math.min(maximumQuantity(product), quantity))
    if (next > (cart[product.id] ?? 0)) {
      trackEvent('store_add_to_cart', '/store', { properties: { target: product.category } })
    }
    setShopping(current => {
      const cart = { ...current.cart }
      if (next === 0) delete cart[product.id]
      else cart[product.id] = next
      return { ...current, cart }
    })
  }

  const handleCheckout = async () => {
    if (!memberToken) {
      onSignIn?.()
      return
    }
    if (cartItems.length === 0 || loading || error) return
    trackEvent('store_checkout_start', '/store', { properties: { method: paymentMethod } })
    setCheckoutLoading(true)
    setCheckoutError(null)
    try {
      const items: StoreCartLine[] = cartItems.map(({ product, quantity }) => ({ productId: product.id, quantity }))
      const order = await checkoutMemberStoreOrder(memberToken, {
        items,
        paymentMethod,
        discountCode: discountCode.trim() || undefined,
      })
      if (order.stripeCheckoutUrl) {
        try { sessionStorage.setItem(pendingCheckoutKey, String(order.id)) } catch { /* Storage can be unavailable. */ }
        if (getActiveConsent().analytics && !isStaffSession()) {
          void flushEvents({ useBeacon: true })
        }
        window.location.assign(order.stripeCheckoutUrl)
        return
      }
      if (order.status === 'placed' || order.status === 'fulfilled') {
        trackConfirmation('store_purchase', '/store', order.id, { method: paymentMethod })
      }
      setConfirmation(order)
      setShopping(current => ({ ...current, cart: {}, availabilityNotice: '' }))
      setRefresh(value => value + 1)
      setDiscountCode('')
      setOrders((current) => [order, ...current.filter((item) => item.id !== order.id)])
    } catch (cause) {
      setCheckoutError(cause instanceof Error ? cause.message : 'Could not complete this store order.')
      setRefresh(value => value + 1)
    } finally {
      setCheckoutLoading(false)
    }
  }

  return (
    <div className="np-store-page">
      <section className="np-store-hero" aria-labelledby="store-heading">
        <div className="np-container np-store-hero-layout">
          <div>
            <nav className="np-store-breadcrumb" aria-label="Breadcrumb"><Link to="/">Home</Link><span aria-hidden="true">/</span><span aria-current="page">Store</span></nav>
            <p className="np-store-eyebrow">Vortex store · Bowie, MD</p>
            <h1 id="store-heading">Gear for training days.</h1>
            <p className="np-store-intro">Training gear and everyday essentials for your next class. Shop online, then pick up your order at the gym.</p>
            <a className="np-store-shop-link" href="#store-products">Shop the store <ArrowDown size={16} aria-hidden="true" /></a>
          </div>
          <div className="np-store-pickup">
            <PackageCheck size={28} strokeWidth={1.5} aria-hidden="true" />
            <div><h2>Pick up at Vortex</h2><p>{BUSINESS_NAP.streetAddress}<br />{BUSINESS_NAP.addressLocality}, {BUSINESS_NAP.addressRegion} {BUSINESS_NAP.postalCode}</p><span>Pickup only. A receipt is emailed when your order is confirmed.</span></div>
          </div>
        </div>
      </section>

      <div className="np-container np-store-content">
        {confirmation && (
          <div className="np-store-notice np-store-notice-success" role="status" data-prerender-dynamic="">
            <Check size={21} aria-hidden="true" />
            <div><strong>Order {confirmation.orderNumber} is confirmed.</strong><p>Your receipt is on its way to {confirmation.purchaserEmail || 'your email'}. Pick up your order at the gym.</p></div>
            <button type="button" onClick={() => setConfirmation(null)} aria-label="Dismiss confirmation"><X size={18} aria-hidden="true" /></button>
          </div>
        )}
        {checkoutReturn === 'cancelled' && !confirmation && <p className="np-store-notice" role="status" data-prerender-dynamic="">Card payment was cancelled. Your cart is saved, so you can try again when you’re ready.</p>}
        {checkoutReturn === 'success' && !confirmation && <div className={`np-store-notice${returnStatus === 'confirmed' ? ' np-store-notice-success' : ''}`} role="status" data-prerender-dynamic="">
          {returnStatus === 'confirmed' ? <p>Your payment is confirmed. We’ll email your receipt. Pick up your order at the gym.</p> : returnStatus === 'pending' ? <div><p>Your payment hasn’t been confirmed yet. Check its status before placing another order.</p><button type="button" className="np-store-text-button" onClick={() => setConfirmationRevision(value => value + 1)}>Check payment status</button></div> : returnStatus === 'unavailable' ? <p>Check your recent orders or emailed receipt for payment confirmation. <Link to="/contact">Contact Vortex</Link> if you need help.</p> : <p>Your payment is being verified. We’ll email your receipt once your order is confirmed.</p>}
        </div>}

        <div className="np-store-layout" data-prerender-dynamic="">
          <section id="store-products" className="np-store-catalog" aria-labelledby="store-products-heading">
            <header className="np-store-section-heading">
              <div><h2 id="store-products-heading">Shop the store</h2><p>Find what you need for your next training day.</p></div>
              <a className="np-store-cart-link" href="#store-order"><ShoppingBag size={18} aria-hidden="true" />View cart <span aria-live="polite">({itemCount})</span></a>
            </header>
            <div className="np-store-filters">
              <label className="np-store-search"><Search size={18} aria-hidden="true" /><input type="search" aria-label="Search store products" placeholder="Search the store" value={query} onChange={event => setQuery(event.target.value)} /></label>
              {availableCategories.length > 1 && <div className="np-store-categories" role="group" aria-label="Filter by category">
                <button type="button" aria-pressed={category === 'all'} onClick={() => setCategory('all')}>All items</button>
                {availableCategories.map(key => <button key={key} type="button" aria-pressed={category === key} onClick={() => setCategory(key)}>{categories[key].label}</button>)}
              </div>}
            </div>
            {error ? <div className="np-store-empty" role="alert"><ShoppingBag size={30} aria-hidden="true" /><h3>We couldn’t load the store.</h3><p>{error}</p><button type="button" className="np-button" onClick={() => setRefresh(value => value + 1)}>Try again</button></div> : loading && products.length === 0 ? (
              <div className="np-store-product-grid" role="status" aria-label="Loading store products">{[1, 2, 3].map(item => <div key={item} className="np-store-skeleton" aria-hidden="true" />)}</div>
            ) : catalog.length === 0 ? (
              <div className="np-store-empty"><ShoppingBag size={30} aria-hidden="true" /><h3>More gear is on the way.</h3><p>The store catalog is being refreshed. Please check back shortly.</p><Link to="/contact">Ask about store items <ArrowUpRight size={16} aria-hidden="true" /></Link></div>
            ) : filteredProducts.length === 0 ? (
              <div className="np-store-empty"><Search size={30} aria-hidden="true" /><h3>No items match your search.</h3><p>Try another search or browse all items.</p><button type="button" className="np-store-text-button" onClick={() => { setQuery(''); setCategory('all') }}>Clear filters</button></div>
            ) : (
              <div className="np-store-product-grid">
                {filteredProducts.map(item => {
                  const selected = item.products.find(product => product.id === selectedSizes[item.key])
                  const product = selected ?? item.products[0]
                  const quantity = selected || !item.sized ? Math.min(cart[product.id] ?? 0, maximumQuantity(product)) : 0
                  const outOfStock = item.products.every(product => maximumQuantity(product) === 0)
                  const selectedOutOfStock = selected != null && maximumQuantity(selected) === 0
                  const needsSize = item.sized && !selected
                  const missingSizes = item.clothing && !item.sized
                  const availableProducts = item.products.filter(product => maximumQuantity(product) > 0)
                  const prices = (availableProducts.length ? availableProducts : item.products).map(product => product.priceCents)
                  const price = selected ? formatMoney(selected.priceCents) : Math.min(...prices) === Math.max(...prices)
                    ? formatMoney(prices[0]) : `From ${formatMoney(Math.min(...prices))}`
                  const ProductIcon = categories[product.category].icon
                  // Sized SKU names carry the authoritative size. Variant descriptions may still describe a sibling size.
                  const description = item.sized ? 'Choose your size to see current availability for pickup at Vortex.' : product.description || 'An everyday essential for Vortex training.'
                  return <article key={item.key} className="np-store-product" aria-labelledby={`store-product-${item.products[0].id}`}>
                    <div className="np-store-product-visual"><span>{formatTags(product.tags?.length ? product.tags : [product.category])}</span><ProductIcon size={48} strokeWidth={1.2} aria-hidden="true" /></div>
                    <div className="np-store-product-copy">
                      <h3 id={`store-product-${item.products[0].id}`}>{item.name}</h3>
                      <p>{description}</p>
                      {item.sized && <label className="np-store-size">Size
                        <select aria-label={`Size for ${item.name}`} value={selected?.id ?? ''} disabled={checkoutLoading || loading} onChange={event => setSelectedSizes(current => ({ ...current, [item.key]: Number(event.target.value) }))}>
                          <option value="" disabled>Choose a size</option>
                          {item.products.map(variant => <option key={variant.id} value={variant.id} disabled={maximumQuantity(variant) === 0}>
                            {clothingSizeLabel(variant)}{maximumQuantity(variant) === 0 ? ' (out of stock)' : ''}
                          </option>)}
                        </select>
                      </label>}
                      <div className="np-store-product-price"><strong>{price}</strong>
                        <span role="status">{outOfStock || selectedOutOfStock ? 'Out of stock' : missingSizes ? 'Size availability not listed' : needsSize ? 'Select a size' : product.inventoryQuantity != null && product.inventoryQuantity <= 5 ? `Only ${product.inventoryQuantity} left` : 'Available'}</span>
                      </div>
                      <div className="np-store-product-action">
                        {missingSizes ? <Link className="np-store-text-button" to="/contact#inquiry">Ask about sizes <ArrowUpRight size={16} aria-hidden="true" /></Link> : outOfStock || selectedOutOfStock ? <button type="button" className="np-button" disabled>Out of stock</button> : quantity === 0 ? <button type="button" className="np-button" disabled={checkoutLoading || loading || needsSize} onClick={() => updateQuantity(product, 1)}><Plus size={17} aria-hidden="true" />Add to cart</button> : <><QuantityControl product={product} quantity={quantity} disabled={checkoutLoading || loading} onChange={next => updateQuantity(product, next)} /><span className="np-store-in-cart"><Check size={14} aria-hidden="true" />In your cart</span></>}
                      </div>
                    </div>
                  </article>
                })}
              </div>
            )}
          </section>

          <aside id="store-order" className="np-store-order" tabIndex={-1} aria-labelledby="store-order-heading" aria-busy={checkoutLoading}>
            <header><div><p className="np-store-eyebrow">Gym pickup</p><h2 id="store-order-heading">Your order</h2></div><ShoppingBag size={23} strokeWidth={1.5} aria-hidden="true" /></header>
            {availabilityNotice && <p className="np-store-availability-notice" role="status">{availabilityNotice}</p>}
            {cartItems.length === 0 ? <div className="np-store-cart-empty"><ShoppingBag size={32} strokeWidth={1.3} aria-hidden="true" /><p>Your cart is ready when you are.</p><span>Add an item to see your order here.</span></div> : <>
              <ul className="np-store-cart-items">{cartItems.map(({ product, quantity }) => <li key={product.id}>
                <div className="np-store-cart-item-heading"><h3>{product.name}</h3><strong>{formatMoney(product.priceCents * quantity)}</strong></div>
                <div className="np-store-cart-item-actions"><QuantityControl product={product} quantity={quantity} disabled={checkoutLoading || loading} onChange={next => updateQuantity(product, next)} /><button type="button" className="np-store-remove" disabled={checkoutLoading} onClick={() => updateQuantity(product, 0)} aria-label={`Remove ${product.name} from cart`}><Trash2 size={16} aria-hidden="true" /></button></div>
              </li>)}</ul>
              <details className="np-store-discount"><summary>Have a discount code?</summary><label>Store discount code<input value={discountCode} disabled={checkoutLoading} onChange={event => setDiscountCode(event.target.value.toUpperCase())} placeholder="Enter code" autoCapitalize="characters" /></label></details>
              {memberToken ? <fieldset className="np-store-payment"><legend>Payment method</legend><div>
                <button type="button" aria-pressed={paymentMethod === 'card'} disabled={checkoutLoading} onClick={() => setPaymentMethod('card')}><CreditCard size={18} aria-hidden="true" /><span>Card</span></button>
                <button type="button" aria-pressed={paymentMethod === 'billing_account'} disabled={checkoutLoading} onClick={() => setPaymentMethod('billing_account')}><ReceiptText size={18} aria-hidden="true" /><span>Monthly account</span></button>
              </div></fieldset> : <p className="np-store-sign-in-note">Sign in with your Vortex account to place your order. Your cart stays saved.</p>}
              <div className="np-store-subtotal"><span>Subtotal</span><strong>{formatMoney(subtotalCents)}</strong></div>
              <p className="np-store-checkout-note">Discounts and any tax are confirmed at checkout.</p>
              {checkoutError && <p ref={checkoutErrorRef} tabIndex={-1} role="alert" className="np-store-checkout-error">{checkoutError}</p>}
              <button type="button" disabled={checkoutLoading || loading || Boolean(error)} onClick={() => void handleCheckout()} className="np-button np-store-checkout">{checkoutLoading ? 'Preparing order…' : memberToken ? paymentMethod === 'card' ? 'Continue to card payment' : 'Bill to monthly account' : 'Sign in to checkout'}<ArrowUpRight size={17} aria-hidden="true" /></button>
              <p className="np-store-order-pickup"><PackageCheck size={16} aria-hidden="true" />Pickup at Vortex Athletics. No shipping.</p>
            </>}
          </aside>
        </div>

        {memberToken && <section className="np-store-orders" aria-labelledby="store-history-heading" data-prerender-dynamic="">
          <header className="np-store-section-heading"><div><p className="np-store-eyebrow">Your account</p><h2 id="store-history-heading">Recent store orders</h2></div><ReceiptText size={24} aria-hidden="true" /></header>
          {ordersLoading ? <p role="status">Loading your orders…</p> : ordersError ? <p>We couldn’t load your recent orders. <button type="button" className="np-store-text-button" onClick={() => setOrdersRevision(value => value + 1)}>Try again</button></p> : orders.length === 0 ? <p>Your orders will appear here after your first purchase.</p> : <ul>{orders.slice(0, 5).map(order => <li key={order.id}>
            <div><strong>{order.orderNumber}</strong><time dateTime={order.createdAt}>{new Date(order.createdAt).toLocaleDateString('en-US')}</time></div>
            <div><strong>{formatMoney(order.totalCents)}</strong><span className={`np-store-order-status np-store-order-status-${order.status}`}>{order.status === 'fulfilled' ? 'Picked up' : order.status === 'placed' ? 'Order confirmed' : order.status === 'cancelled' ? 'Cancelled' : 'Awaiting payment'}</span></div>
          </li>)}</ul>}
        </section>}
        <p className="np-store-help">Questions about an item or pickup? <Link to="/contact">Contact Vortex <ArrowUpRight size={14} aria-hidden="true" /></Link></p>
      </div>
    </div>
  )
}
