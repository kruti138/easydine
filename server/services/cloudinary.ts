import crypto from 'node:crypto';
import { v2 as cloudinary, type UploadApiResponse } from 'cloudinary';

export type ImageKind = 'logo' | 'cover' | 'menu' | 'category' | 'branding' | 'profile';

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

export function isCloudinaryConfigured(): boolean {
  return Boolean(
    process.env.CLOUDINARY_CLOUD_NAME?.trim()
    && process.env.CLOUDINARY_API_KEY?.trim()
    && process.env.CLOUDINARY_API_SECRET?.trim()
  );
}

export function configureCloudinary(): void {
  if (!isCloudinaryConfigured()) return;
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME?.trim(),
    api_key: process.env.CLOUDINARY_API_KEY?.trim(),
    api_secret: process.env.CLOUDINARY_API_SECRET?.trim(),
    secure: true,
  });
}

export function validateCloudinaryFolderSegment(value: string): boolean {
  return /^[a-zA-Z0-9_-]{1,128}$/.test(value);
}

/**
 * Maps each uploaded image kind to a unique `(ownerType, ownerId)` slot in
 * `image_assets` so restaurant logo, cover, branding, and user profile images
 * never collide on `(restaurant_id, owner_type, owner_id)` and overwrite/delete
 * one another.
 */
export function resolveImageAssetTarget(
  kind: ImageKind,
  restaurantId: string,
  userId?: string,
  requestedOwnerId?: unknown
): { ownerType: string; ownerId: string } {
  switch (kind) {
    case 'logo':
      return { ownerType: 'RESTAURANT_LOGO', ownerId: restaurantId };
    case 'cover':
      return { ownerType: 'RESTAURANT_COVER', ownerId: restaurantId };
    case 'branding':
      return { ownerType: 'RESTAURANT_BRANDING', ownerId: restaurantId };
    case 'profile':
      return { ownerType: 'USER_PROFILE', ownerId: String(userId || restaurantId) };
    case 'menu':
      return { ownerType: 'MENU_ITEM', ownerId: String(requestedOwnerId || '') };
    case 'category':
      return { ownerType: 'CATEGORY', ownerId: String(requestedOwnerId || '') };
  }
}

export function getImageFolder(restaurantId: string, kind: ImageKind): string {
  if (!validateCloudinaryFolderSegment(restaurantId)) throw new Error('Invalid restaurant identifier');
  const environment = process.env.NODE_ENV === 'production' ? 'production' : 'test';
  return `easydine/${environment}/restaurants/${restaurantId}/${kind}`;
}

export function getTransformation(kind: ImageKind): string {
  if (kind === 'logo' || kind === 'profile') return 'f_auto,q_auto,c_pad,w_400,h_400';
  if (kind === 'cover') return 'f_auto,q_auto,c_fill,w_1600,h_900';
  if (kind === 'menu') return 'f_auto,q_auto,c_fill,w_800,h_800';
  if (kind === 'category') return 'f_auto,q_auto,c_fill,w_800,h_800';
  return 'f_auto,q_auto,c_limit,w_1600,h_1600';
}

export function getDeliveryUrl(secureUrl: string, kind: ImageKind): string {
  if (!secureUrl || !secureUrl.includes('/image/upload/')) return secureUrl;
  return secureUrl.replace('/image/upload/', `/image/upload/${getTransformation(kind)}/`);
}

export async function uploadImage(params: {
  restaurantId: string;
  kind: ImageKind;
  buffer: Buffer;
  timeoutMs?: number;
}): Promise<UploadApiResponse & { asset_id?: string }> {
  configureCloudinary();
  if (!isCloudinaryConfigured()) throw new Error('Cloudinary is not configured');
  if (params.buffer.length > MAX_IMAGE_BYTES) throw new Error('Image exceeds 5 MB upload limit');

  const assetId = crypto.randomUUID();
  const publicId = `${assetId}`;
  return await new Promise((resolve, reject) => {
    const upload = cloudinary.uploader.upload_stream(
      {
        folder: getImageFolder(params.restaurantId, params.kind),
        public_id: publicId,
        resource_type: 'image',
        overwrite: false,
        unique_filename: false,
        timeout: params.timeoutMs ?? 30_000,
        transformation: [{ fetch_format: 'auto', quality: 'auto' }],
        context: {
          easydine_restaurant_id: params.restaurantId,
          easydine_asset_kind: params.kind,
        },
      },
      (error, result) => {
        if (error || !result) {
          reject(new Error(error?.message || 'Cloudinary upload failed'));
          return;
        }
        resolve(result);
      }
    );
    upload.end(params.buffer);
  });
}

export async function deleteImage(publicId: string): Promise<boolean> {
  configureCloudinary();
  if (!publicId.startsWith('easydine/')) {
    throw new Error('Refusing to delete an untrusted or external asset');
  }
  if (!isCloudinaryConfigured()) return false;
  const result = await cloudinary.uploader.destroy(publicId, {
    resource_type: 'image',
    invalidate: true,
  });
  return result.result === 'ok' || result.result === 'not found';
}
