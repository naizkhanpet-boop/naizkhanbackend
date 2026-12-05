import { v2 as cloudinary } from 'cloudinary';
import { config } from '../config.js';

cloudinary.config({
  cloud_name: config.cloudinary.cloudName,
  api_key: config.cloudinary.apiKey,
  api_secret: config.cloudinary.apiSecret,
  secure: true
});

export function cloudinaryReady() {
  return Boolean(config.cloudinary.cloudName && config.cloudinary.apiKey && config.cloudinary.apiSecret);
}

/** Buffer-ийг Cloudinary руу upload хийнэ. 1600px-ээс том бол жижигрүүлнэ. */
export function uploadBuffer(buffer, subfolder = 'listings') {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        folder: `${config.cloudinary.folder}/${subfolder}`,
        resource_type: 'image',
        transformation: [{ width: 1600, height: 1600, crop: 'limit' }, { quality: 'auto', fetch_format: 'auto' }]
      },
      (err, result) => {
        if (err) return reject(err);
        resolve({ url: result.secure_url, publicId: result.public_id });
      }
    );
    stream.end(buffer);
  });
}

/** Олон зургийг устгах (алдааг залгина — best effort) */
export async function destroyImages(publicIds) {
  const ids = publicIds.filter(Boolean);
  if (!ids.length || !cloudinaryReady()) return;
  await Promise.allSettled(ids.map((id) => cloudinary.uploader.destroy(id)));
}
