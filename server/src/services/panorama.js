// Phone panoramas for 360° tours: validate, optimise and thumbnail with sharp.
import sharp from 'sharp';
import { HttpError } from '../utils/http.js';

const MAX_WIDTH = 4096; // larger textures fail to render on many phones (WebGL limit)

/**
 * Checks and optimises an uploaded panorama.
 *  - 2:1 (1.85 to 2.15) → full photo sphere;
 *  - wider (a phone "Panorama" strip from a full turn) → partial panorama, haov° wide, haov/ratio tall;
 *  - narrower → a normal photo, refused with a note on how to shoot one.
 * Returns JPEG buffers (panorama ≤ 4096px wide, 480×240 thumbnail) and the projection.
 */
export async function processPanorama(buffer, { haov } = {}) {
  let rotated;
  try {
    rotated = await sharp(buffer, { failOn: 'none', limitInputPixels: 300_000_000 }).rotate().toBuffer(); // EXIF orientation
  } catch {
    throw new HttpError(400, 'Could not read this image. Upload a JPG, PNG or WebP panorama.');
  }
  const { width, height } = await sharp(rotated).metadata();
  if (!width || !height) throw new HttpError(400, 'Could not read this image.');

  const ratio = width / height;
  if (ratio < 1.85) {
    throw new HttpError(
      400,
      `This looks like a normal photo (${ratio.toFixed(2)}:1). Use your phone's Panorama mode and turn a full circle, or upload a 2:1 photo sphere.`
    );
  }

  let projection;
  if (ratio <= 2.15) {
    projection = { type: 'sphere', haov: 360, vaov: 180 };
  } else {
    const h = Math.min(360, Math.max(90, Number(haov) || 360));
    projection = { type: 'partial', haov: h, vaov: Number((h / ratio).toFixed(2)) };
  }

  const { data: panorama, info } = await sharp(rotated)
    .resize({ width: Math.min(MAX_WIDTH, width), withoutEnlargement: true })
    .jpeg({ quality: 82, mozjpeg: true, progressive: true })
    .toBuffer({ resolveWithObject: true });
  const thumb = await sharp(rotated).resize(480, 240, { fit: 'cover', position: 'centre' }).jpeg({ quality: 75 }).toBuffer();

  return { panorama, thumb, width: info.width, height: info.height, projection };
}
