const managedImagePattern = /^(https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\/f_auto,q_auto,c_fill,)w_(800|1600),h_(800|900)(\/v\d+\/[^?#]+)$/;

export function cloudinaryImageSrcSet(url: string, widths: readonly number[]): string | undefined {
  const match = managedImagePattern.exec(url);
  if (!match) return undefined;

  const [, prefix, width, height, assetPath] = match;
  return widths.map((size) => {
    const resizedHeight = Math.round(size * Number(height) / Number(width));
    return `${prefix}w_${size},h_${resizedHeight}${assetPath} ${size}w`;
  }).join(', ');
}
