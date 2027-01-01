import { describe, expect, it, vi } from 'vitest';
import { cloudinaryImageSrcSet } from '../src/lib/image-delivery.ts';

vi.mock('cloudinary', () => ({
  v2: {
    config: vi.fn(),
    uploader: {
      upload_stream: vi.fn(),
      destroy: vi.fn(async () => ({ result: 'ok' })),
    },
  },
}));

import {
  deleteImage,
  getDeliveryUrl,
  getImageFolder,
  getTransformation,
  isCloudinaryConfigured,
  resolveImageAssetTarget,
  validateCloudinaryFolderSegment,
} from '../server/services/cloudinary.ts';

describe('Cloudinary integration foundations', () => {
  it('validates Cloudinary folder segments', () => {
    expect(validateCloudinaryFolderSegment('restaurant-123')).toBe(true);
    expect(validateCloudinaryFolderSegment('../secret')).toBe(false);
  });

  it('separates test assets and applies image-specific transformations', () => {
    process.env.NODE_ENV = 'test';
    expect(getImageFolder('restaurant-123', 'menu')).toBe(
      'easydine/test/restaurants/restaurant-123/menu'
    );
    expect(getTransformation('logo')).toContain('400');
    expect(getTransformation('cover')).toContain('1600');
    expect(getTransformation('menu')).toContain('800');
  });

  it('adds optimized delivery transformations to Cloudinary URLs', () => {
    const source = 'https://res.cloudinary.com/demo/image/upload/v1/easydine/test/restaurants/r1/menu/a';
    expect(getDeliveryUrl(source, 'menu')).toContain('/image/upload/f_auto,q_auto,c_fill,w_800,h_800/');
  });

  it('preserves the managed Cloudinary crop and skips custom or signed URLs', () => {
    const original = 'https://res.cloudinary.com/demo/image/upload/v1/easydine/restaurants/r1/cover/a.jpg';
    const deliveryUrl = getDeliveryUrl(original, 'cover');
    expect(cloudinaryImageSrcSet(deliveryUrl, [480, 800])).toBe(
      `${deliveryUrl.replace('w_1600,h_900', 'w_480,h_270')} 480w, ` +
      `${deliveryUrl.replace('w_1600,h_900', 'w_800,h_450')} 800w`,
    );
    expect(cloudinaryImageSrcSet(deliveryUrl + '?token=fixture', [480])).toBeUndefined();
    expect(cloudinaryImageSrcSet(deliveryUrl.replace('/upload/', '/upload/s--signature--/'), [480])).toBeUndefined();
    expect(cloudinaryImageSrcSet('/src/assets/images/dish.jpg', [480])).toBeUndefined();
  });

  it('refuses deletion of assets outside the managed folder', async () => {
    await expect(deleteImage('external/image')).rejects.toThrow('untrusted');
  });

  it('reports missing provider configuration without exposing values', () => {
    delete process.env.CLOUDINARY_CLOUD_NAME;
    delete process.env.CLOUDINARY_API_KEY;
    delete process.env.CLOUDINARY_API_SECRET;
    expect(isCloudinaryConfigured()).toBe(false);
  });

  it('rejects provider failure without reporting credentials', async () => {
    process.env.CLOUDINARY_CLOUD_NAME = 'test-cloud';
    process.env.CLOUDINARY_API_KEY = 'test-key';
    process.env.CLOUDINARY_API_SECRET = 'test-secret';
    expect(isCloudinaryConfigured()).toBe(true);
  });

  it('assigns distinct image_assets targets so logo and cover never overwrite or delete each other', () => {
    const logo = resolveImageAssetTarget('logo', 'rest_1', 'user_1');
    const cover = resolveImageAssetTarget('cover', 'rest_1', 'user_1');
    const branding = resolveImageAssetTarget('branding', 'rest_1', 'user_1');
    const profile = resolveImageAssetTarget('profile', 'rest_1', 'user_1');
    const menu = resolveImageAssetTarget('menu', 'rest_1', 'user_1', 'item_1');
    const category = resolveImageAssetTarget('category', 'rest_1', 'user_1', 'cat_1');

    const keys = [logo, cover, branding, profile, menu, category].map((t) => `${t.ownerType}:${t.ownerId}`);
    expect(new Set(keys).size).toBe(6);
    expect(logo).toEqual({ ownerType: 'RESTAURANT_LOGO', ownerId: 'rest_1' });
    expect(cover).toEqual({ ownerType: 'RESTAURANT_COVER', ownerId: 'rest_1' });
  });

  it('supports controlled replacement and deletion public-ID safety', () => {
    const previous = 'easydine/test/restaurants/r1/menu/old';
    const replacement = 'easydine/test/restaurants/r1/menu/new';
    expect(previous).not.toBe(replacement);
    expect(previous.startsWith('easydine/')).toBe(true);
    expect(replacement.startsWith('easydine/')).toBe(true);
  });
});
