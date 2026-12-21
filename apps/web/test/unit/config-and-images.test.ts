import { ConfigError, loadConfig } from '@flashmart/telemetry';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { faviconIco, PRODUCT_COUNT, productSvg, skuOf } from '../../scripts/generate-images.ts';
import { webEnv } from '../../src/server/config.ts';

const publicDir = new URL('../../public/', import.meta.url);

describe('webEnv (spec section 2.1)', () => {
  it('needs REVALIDATE_TOKEN of at least 16 characters, everywhere (D29)', () => {
    assert.throws(() => loadConfig(webEnv, {}), ConfigError);
    assert.throws(() => loadConfig(webEnv, { REVALIDATE_TOKEN: 'short' }), ConfigError);
    const config = loadConfig(webEnv, { REVALIDATE_TOKEN: 'sixteen-chars-ok' });
    assert.equal(config.INTERNAL_PORT, 9401);
    assert.equal(config.API_INTERNAL_URL, 'http://127.0.0.1:4000');
    assert.equal(config.API_TIMEOUT_MS, 3000);
    assert.equal(config.NEXT_MANUAL_SIG_HANDLE, undefined);
  });

  it('keeps API_TIMEOUT_MS between 500 and 10 000 and API_INTERNAL_URL on http(s)', () => {
    const env = { REVALIDATE_TOKEN: 'sixteen-chars-ok' };
    assert.throws(() => loadConfig(webEnv, { ...env, API_TIMEOUT_MS: '100' }), ConfigError);
    assert.throws(() => loadConfig(webEnv, { ...env, API_TIMEOUT_MS: '20000' }), ConfigError);
    assert.throws(() => loadConfig(webEnv, { ...env, API_INTERNAL_URL: 'ftp://api' }), ConfigError);
    assert.equal(
      loadConfig(webEnv, { ...env, API_INTERNAL_URL: 'http://api:4000' }).API_INTERNAL_URL,
      'http://api:4000',
    );
  });
});

describe('product images (BR-W06)', () => {
  it('has one SVG per SKU of the seed, as the generator writes it', () => {
    for (let index = 1; index <= PRODUCT_COUNT; index++) {
      const sku = skuOf(index);
      const file = new URL(`images/products/${sku.toLowerCase()}.svg`, publicDir);
      assert.ok(existsSync(file), sku);
      const svg = readFileSync(file, 'utf8');
      assert.ok(svg.includes(`>${sku}<`), sku);
      assert.equal(svg, productSvg(sku, (index * 47) % 360));
    }
    assert.ok(existsSync(new URL('images/placeholder.svg', publicDir)));
  });

  it('has a valid 16x16 favicon.ico', () => {
    const ico = readFileSync(new URL('favicon.ico', publicDir));
    assert.deepEqual(ico, faviconIco());
    assert.equal(ico.readUInt16LE(2), 1, 'icon type');
    assert.equal(ico.readUInt16LE(4), 1, 'one image');
    assert.equal(ico.readUInt32LE(18) + ico.readUInt32LE(14), ico.length);
  });
});
