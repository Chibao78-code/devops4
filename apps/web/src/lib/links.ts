// Same-origin page links (docs/specs/S1-09-web.md BR-W30, BR-W34).

export function productHref(productId: string): string {
  return `/products/${encodeURIComponent(productId)}`;
}

export function orderHref(orderId: string): string {
  return `/orders/${encodeURIComponent(orderId)}`;
}

export function checkoutHref(productId: string, quantity: number): string {
  return `/checkout?${new URLSearchParams({ product_id: productId, quantity: String(quantity) }).toString()}`;
}
