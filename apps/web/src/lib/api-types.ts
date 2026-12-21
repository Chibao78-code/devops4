// Shapes of the api responses web reads (docs/specs/api-openapi.yaml). The parsers check the fields
// the pages use, so a wrong answer shows an error message instead of breaking the page.

export interface FlashSaleView {
  id: string;
  sale_price_vnd: number;
  starts_at: string;
  ends_at: string;
  per_order_limit: number;
}

export interface Product {
  id: string;
  sku: string;
  name: string;
  price_vnd: number;
  image_path: string;
  available: number;
  /** The running or the next flash sale; clients compare its times with the current time. */
  flash_sale: FlashSaleView | null;
  updated_at: string;
}

export interface OrderItem {
  product_id: string;
  sku: string;
  name: string;
  quantity: number;
  unit_price_vnd: number;
}

export interface Order {
  order_id: string;
  status: string;
  total_vnd: number;
  created_at: string;
  expires_at: string;
  paid_at: string | null;
  closed_at: string | null;
  close_reason: string | null;
  items: OrderItem[];
}

export interface FlashSale extends FlashSaleView {
  product_id: string;
}

export interface AdminProduct {
  id: string;
  sku: string;
  name: string;
  price_vnd: number;
  initial: number;
  available: number;
  updated_at: string;
  flash_sales: FlashSale[];
}

type Json = Record<string, unknown>;

export function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const isString = (value: unknown): value is string => typeof value === 'string';
const isInteger = (value: unknown): value is number => Number.isInteger(value);
const isNullableString = (value: unknown): value is string | null =>
  value === null || typeof value === 'string';

function parseFlashSaleView(value: unknown): FlashSaleView | null | undefined {
  if (value === null) return null;
  if (
    !isObject(value) ||
    !isString(value['id']) ||
    !isInteger(value['sale_price_vnd']) ||
    !isString(value['starts_at']) ||
    !isString(value['ends_at']) ||
    !isInteger(value['per_order_limit'])
  ) {
    return undefined;
  }
  return value as unknown as FlashSaleView;
}

export function parseProduct(value: unknown): Product | undefined {
  if (
    !isObject(value) ||
    !isString(value['id']) ||
    !isString(value['sku']) ||
    !isString(value['name']) ||
    !isInteger(value['price_vnd']) ||
    !isString(value['image_path']) ||
    !isInteger(value['available'])
  ) {
    return undefined;
  }
  const sale = parseFlashSaleView(value['flash_sale'] ?? null);
  if (sale === undefined) return undefined;
  return { ...(value as unknown as Product), flash_sale: sale };
}

/** The products of `GET /api/public/products`, or undefined when the body is not a product list. */
export function parseProductList(value: unknown): Product[] | undefined {
  if (!isObject(value) || !Array.isArray(value['products'])) return undefined;
  const products = value['products'].map(parseProduct);
  return products.every((p) => p !== undefined) ? products : undefined;
}

export function parseOrder(value: unknown): Order | undefined {
  if (
    !isObject(value) ||
    !isString(value['order_id']) ||
    !isString(value['status']) ||
    !isInteger(value['total_vnd']) ||
    !isString(value['expires_at']) ||
    !isNullableString(value['paid_at'] ?? null) ||
    !Array.isArray(value['items'])
  ) {
    return undefined;
  }
  const itemsValid = value['items'].every(
    (item) =>
      isObject(item) &&
      isString(item['name']) &&
      isInteger(item['quantity']) &&
      isInteger(item['unit_price_vnd']),
  );
  return itemsValid ? (value as unknown as Order) : undefined;
}

export function parseAdminProducts(value: unknown): AdminProduct[] | undefined {
  if (!isObject(value) || !Array.isArray(value['products'])) return undefined;
  const valid = value['products'].every(
    (p) =>
      isObject(p) &&
      isString(p['id']) &&
      isString(p['sku']) &&
      isString(p['name']) &&
      isInteger(p['price_vnd']) &&
      isInteger(p['initial']) &&
      isInteger(p['available']) &&
      Array.isArray(p['flash_sales']),
  );
  return valid ? (value['products'] as AdminProduct[]) : undefined;
}
