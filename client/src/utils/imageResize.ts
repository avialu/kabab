import { IMAGE_CONSTANTS } from "./imageConstants";

/**
 * Validate image file format using magic numbers (file signatures)
 * This is more reliable than checking MIME type alone
 */
async function validateImageMagicNumbers(file: File): Promise<boolean> {
  return new Promise((resolve) => {
    const reader = new FileReader();

    reader.onload = (e) => {
      const arr = new Uint8Array(e.target?.result as ArrayBuffer);

      // Check magic numbers for common image formats
      // JPEG: FF D8 FF
      if (arr[0] === 0xff && arr[1] === 0xd8 && arr[2] === 0xff) {
        resolve(true);
        return;
      }

      // PNG: 89 50 4E 47
      if (
        arr[0] === 0x89 &&
        arr[1] === 0x50 &&
        arr[2] === 0x4e &&
        arr[3] === 0x47
      ) {
        resolve(true);
        return;
      }

      // GIF: 47 49 46 38
      if (
        arr[0] === 0x47 &&
        arr[1] === 0x49 &&
        arr[2] === 0x46 &&
        arr[3] === 0x38
      ) {
        resolve(true);
        return;
      }

      // WebP: 52 49 46 46 (RIFF) ... 57 45 42 50 (WEBP)
      if (
        arr[0] === 0x52 &&
        arr[1] === 0x49 &&
        arr[2] === 0x46 &&
        arr[3] === 0x46
      ) {
        if (
          arr.length >= 12 &&
          arr[8] === 0x57 &&
          arr[9] === 0x45 &&
          arr[10] === 0x42 &&
          arr[11] === 0x50
        ) {
          resolve(true);
          return;
        }
      }

      resolve(false);
    };

    reader.onerror = () => resolve(false);

    // Read first 12 bytes to check magic numbers
    reader.readAsArrayBuffer(file.slice(0, 12));
  });
}

/** Why a photo was refused before uploading */
export type ImageProblem = "tooBig" | "unsupported";

export class ImageProblemError extends Error {
  constructor(readonly problem: ImageProblem, message: string) {
    super(message);
  }
}

export async function resizeAndCompressImage(file: File): Promise<string> {
  return new Promise(async (resolve, reject) => {
    // Validate magic numbers first
    const isValidImage = await validateImageMagicNumbers(file);
    if (!isValidImage) {
      reject(
        new ImageProblemError(
          "unsupported",
          "Invalid image format. Only JPEG, PNG, GIF, and WebP are supported."
        )
      );
      return;
    }

    // An object URL lets the browser read the file directly. A data URL would
    // hold a big photo in memory as text, several times its size.
    const url = URL.createObjectURL(file);
    const img = new Image();

    img.onload = async () => {
      try {
        // More pixels than a phone can safely decode. Counted by area, so
        // long panoramas are fine.
        if (img.width * img.height > IMAGE_CONSTANTS.MAX_PIXELS) {
          reject(new ImageProblemError("tooBig", "Image has too many pixels"));
          return;
        }

        // Calculate new dimensions
        let width = img.width;
        let height = img.height;

        if (
          width > IMAGE_CONSTANTS.MAX_DIMENSION ||
          height > IMAGE_CONSTANTS.MAX_DIMENSION
        ) {
          if (width > height) {
            height = (height / width) * IMAGE_CONSTANTS.MAX_DIMENSION;
            width = IMAGE_CONSTANTS.MAX_DIMENSION;
          } else {
            width = (width / height) * IMAGE_CONSTANTS.MAX_DIMENSION;
            height = IMAGE_CONSTANTS.MAX_DIMENSION;
          }
        }

        // Create canvas
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;

        const ctx = canvas.getContext("2d");
        if (!ctx) {
          reject(new Error("Could not get canvas context"));
          return;
        }

        // "load" can fire before a big photo is fully decoded (seen on
        // iPhones): drawing then would save half a picture
        await img.decode().catch(() => {});

        // JPEG has no transparency: without this it would turn black
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, width, height);

        // Draw image
        ctx.drawImage(img, 0, 0, width, height);

        // Try to compress to target size
        let quality = IMAGE_CONSTANTS.INITIAL_QUALITY;
        let result = canvas.toDataURL("image/jpeg", quality);

        // Iteratively reduce quality if needed
        while (
          result.length >
            IMAGE_CONSTANTS.TARGET_SIZE *
              IMAGE_CONSTANTS.BASE64_SIZE_MULTIPLIER &&
          quality > IMAGE_CONSTANTS.MIN_QUALITY
        ) {
          quality -= IMAGE_CONSTANTS.QUALITY_STEP;
          result = canvas.toDataURL("image/jpeg", quality);
        }

        resolve(result);
      } catch (error) {
        reject(error);
      } finally {
        URL.revokeObjectURL(url);
      }
    };

    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Failed to load image"));
    };

    img.src = url;
  });
}

export interface ProcessedImage {
  file: File;
  imageData: string;
  error?: string;
  problem?: ImageProblem;
}

const isHeavy = (file: File) => file.size > IMAGE_CONSTANTS.HEAVY_FILE_SIZE;

/**
 * Process multiple images in parallel batches
 */
export async function resizeAndCompressImages(
  files: File[],
  onProgress?: (completed: number, total: number, fileName: string) => void
): Promise<ProcessedImage[]> {
  const results: ProcessedImage[] = [];

  // Process files in batches. Big photos go one at a time: decoding several
  // together can run a phone out of memory.
  for (let i = 0; i < files.length; ) {
    let size = 1;
    if (!isHeavy(files[i])) {
      while (
        size < IMAGE_CONSTANTS.PARALLEL_BATCH_SIZE &&
        i + size < files.length &&
        !isHeavy(files[i + size])
      ) {
        size++;
      }
    }
    const batch = files.slice(i, i + size);
    i += size;

    const batchPromises = batch.map(async (file) => {
      // Validate file first
      const validationError = validateImageFile(file);
      if (validationError) {
        return { file, imageData: "", ...validationError };
      }

      try {
        const imageData = await resizeAndCompressImage(file);
        if (onProgress) {
          const completed = results.filter((r) => !r.error).length + 1;
          onProgress(completed, files.length, file.name);
        }
        return { file, imageData };
      } catch (err) {
        const error =
          err instanceof Error ? err.message : "Failed to process image";
        const problem = err instanceof ImageProblemError ? err.problem : undefined;
        return { file, imageData: "", error, problem };
      }
    });

    const batchResults = await Promise.all(batchPromises);
    results.push(...batchResults);
  }

  return results;
}

/**
 * Handle single image upload from file input event
 * Consolidates the common pattern used across ProfileImageUpload, GameBoard, and ModalContent
 */
export async function handleImageUploadEvent(
  event: React.ChangeEvent<HTMLInputElement>,
  onSuccess: (imageData: string) => void,
  onError?: (error: Error) => void,
  inputRef?: React.RefObject<HTMLInputElement | null>
): Promise<void> {
  const file = event.target.files?.[0];
  if (!file) return;

  try {
    const imageData = await resizeAndCompressImage(file);
    onSuccess(imageData);
  } catch (err) {
    const error =
      err instanceof Error ? err : new Error("Failed to process image");
    console.error("Failed to process image:", error);
    onError?.(error);
  } finally {
    // Reset input so same file can be selected again
    if (inputRef?.current) {
      inputRef.current.value = "";
    } else if (event.target) {
      event.target.value = "";
    }
  }
}

function validateImageFile(
  file: File
): { error: string; problem: ImageProblem } | null {
  if (!file.type.startsWith("image/")) {
    return { error: "File must be an image", problem: "unsupported" };
  }

  if (file.size > IMAGE_CONSTANTS.MAX_FILE_SIZE) {
    return { error: "File too large", problem: "tooBig" };
  }

  return null;
}
