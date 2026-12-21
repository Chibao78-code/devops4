// Product images are SVG files in public/images/products, one per SKU of the seed (BR-W06).

export const PLACEHOLDER_IMAGE = '/images/placeholder.svg';

const IMAGE_PATH = /^\/images\/[a-z0-9/_-]+\.svg$/;

/** The api's `image_path` when it points at one of our images, else a placeholder. */
export function safeImagePath(path: string): string {
  return IMAGE_PATH.test(path) && !path.includes('..') ? path : PLACEHOLDER_IMAGE;
}
