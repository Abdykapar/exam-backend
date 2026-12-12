import sharp from 'sharp';

/** Formats people upload photos in. SVG is left out: it can carry scripts and links. */
const ACCEPTED_FORMATS = new Set([
  'jpeg',
  'png',
  'webp',
  'gif',
  'avif',
  'heif',
  'tiff',
]);

/** Largest input we decode (about 50 megapixels), so a small file can't expand into gigabytes. */
const MAX_INPUT_PIXELS = 50_000_000;

export const SMALL_SIZE = 480;

export class InvalidImageError extends Error {}

export interface ProcessedImage {
  large: Buffer;
  small: Buffer;
  width: number;
  height: number;
}

/**
 * Checks that the bytes are a photo (by content, not by the name or type the browser
 * sent), turns it upright, drops all metadata (EXIF can hold the GPS position) and
 * makes two WebP copies: the longest side at most `maxSize`, and a 480px thumbnail.
 */
export async function processImage(
  input: Buffer,
  maxSize: number,
): Promise<ProcessedImage> {
  let format: string | undefined;
  try {
    ({ format } = await sharp(input, {
      limitInputPixels: MAX_INPUT_PIXELS,
    }).metadata());
  } catch {
    throw new InvalidImageError('The file is not an image');
  }
  if (!format || !ACCEPTED_FORMATS.has(format)) {
    throw new InvalidImageError(
      'Upload a JPEG, PNG, WebP, GIF, AVIF or HEIC image',
    );
  }

  // Only the first frame of an animated GIF/WebP is kept
  const base = () =>
    sharp(input, { limitInputPixels: MAX_INPUT_PIXELS }).rotate();
  const toWebp = (size: number) =>
    base()
      .resize(size, size, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer({ resolveWithObject: true });

  try {
    const [large, small] = await Promise.all([
      toWebp(maxSize),
      toWebp(Math.min(SMALL_SIZE, maxSize)),
    ]);
    return {
      large: large.data,
      small: small.data,
      width: large.info.width,
      height: large.info.height,
    };
  } catch {
    throw new InvalidImageError('The image could not be read');
  }
}
