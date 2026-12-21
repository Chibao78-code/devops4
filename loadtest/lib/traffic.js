// The two kinds of iterations of baseline and flash-sale: one browsing request, or one order (paid
// or not). `flashShare` is the share of browsing and orders that go to the flash sale product.
import {
  completePayment,
  getProduct,
  listProducts,
  pick,
  placeOrder,
  viewHomePage,
  viewProductPage,
  WEB_PAGES,
} from './flashmart.js';

function productFor(data, flashShare, ids) {
  return data.flashId !== null && Math.random() < flashShare ? data.flashId : pick(ids);
}

/**
 * One browsing request. With the web pages: home, product page, product list or product, a quarter
 * each. Without (WEB_PAGES=false): a quarter product list, three quarters product.
 */
export function browse(data, { flashShare }) {
  const roll = Math.random();
  const productId = productFor(data, flashShare, data.allIds);
  if (WEB_PAGES && roll < 0.25) {
    viewHomePage();
  } else if (WEB_PAGES && roll < 0.5) {
    viewProductPage(productId);
  } else if (roll < (WEB_PAGES ? 0.75 : 0.25)) {
    listProducts();
  } else {
    getProduct(productId);
  }
}

/**
 * One order of one unit, then the payment when `pay` is true. On the flash sale product 409
 * out_of_stock is a normal answer once the stock is sold.
 */
export function checkout(data, { flashShare, pay }) {
  const productId = productFor(data, flashShare, data.regularIds);
  const expected = productId === data.flashId ? [201, 409] : [201];
  const order = placeOrder(data, productId, expected);
  if (order !== undefined && pay) {
    completePayment(order);
  }
}
