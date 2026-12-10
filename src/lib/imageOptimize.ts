// Client-side HTML5 Canvas image compression utility to minimize upload & egress bandwidth.
// Always produces a compact WebP/JPEG Blob (never raw Base64 in database text columns).

export interface CompressImageOptions {
  maxWidth?: number;
  maxHeight?: number;
  quality?: number;
  mimeType?: 'image/webp' | 'image/jpeg';
}

export async function compressImageFile(
  file: File,
  options: CompressImageOptions = {}
): Promise<Blob> {
  const {
    maxWidth = 1000,
    maxHeight = 1000,
    quality = 0.78,
    mimeType = 'image/webp',
  } = options;

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Gagal membaca file gambar untuk kompresi.'));
      el.src = objectUrl;
    });

    const scale = Math.min(1, maxWidth / img.width, maxHeight / img.height);
    const targetWidth = Math.max(1, Math.round(img.width * scale));
    const targetHeight = Math.max(1, Math.round(img.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas browser tidak tersedia untuk kompresi gambar.');
    }

    ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((result) => resolve(result), mimeType, quality);
    });

    if (blob) return blob;

    // Fallback to JPEG if WebP encoding is unsupported on older mobile browsers
    const fallbackBlob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((result) => resolve(result), 'image/jpeg', quality);
    });
    if (!fallbackBlob) {
      throw new Error('Gagal mengompresi gambar.');
    }
    return fallbackBlob;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
