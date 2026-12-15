/**
 * Inline same-campus HTML images via the authenticated learning path service.
 * Never send a campus access token to a URL from a different origin.
 */

const MAX_INLINE_IMAGES = 16
const MAX_CONCURRENT_IMAGES = 4
const MAX_IMAGE_BYTES = 8 * 1024 * 1024
const SUPPORTED_IMAGE_MIME = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/bmp",
  "image/avif",
])

export type HtmlImageAssetFetcher = (path: string, signal?: AbortSignal) => Promise<Blob>

interface ImageTarget {
  path: string
  absoluteUrl: string
}

function resolveImageTarget(src: string, baseUrl: URL, campusUrl: URL): ImageTarget | null {
  const trimmed = src.trim()
  if (!trimmed || trimmed.startsWith("#") || /^(?:data|blob):/i.test(trimmed)) return null

  let url: URL
  try {
    url = new URL(trimmed, baseUrl)
  } catch {
    return null
  }

  if (
    url.origin !== campusUrl.origin ||
    url.username ||
    url.password ||
    !["https:", "http:"].includes(url.protocol)
  ) {
    return null
  }

  const campusPrefix = campusUrl.pathname.endsWith("/")
    ? campusUrl.pathname
    : `${campusUrl.pathname}/`
  if (!url.pathname.startsWith(campusPrefix)) return null

  const relativePath = url.pathname.slice(campusPrefix.length)
  if (!relativePath) return null

  return {
    path: relativePath + url.search,
    absoluteUrl: url.toString(),
  }
}

async function supportedImageMime(blob: Blob): Promise<string | null> {
  if (blob.size === 0 || blob.size > MAX_IMAGE_BYTES) return null

  const declared = blob.type.split(";", 1)[0]?.trim().toLowerCase() ?? ""
  if (SUPPORTED_IMAGE_MIME.has(declared)) return declared
  const signature = new Uint8Array(await blob.slice(0, 16).arrayBuffer())
  if (
    signature.length >= 4 &&
    signature[0] === 0x89 &&
    signature[1] === 0x50 &&
    signature[2] === 0x4e &&
    signature[3] === 0x47
  )
    return "image/png"
  if (signature[0] === 0xff && signature[1] === 0xd8 && signature[2] === 0xff) return "image/jpeg"
  if (signature.length >= 3 && String.fromCharCode(...signature.slice(0, 3)) === "GIF") {
    return "image/gif"
  }
  if (
    signature.length >= 12 &&
    String.fromCharCode(...signature.slice(0, 4)) === "RIFF" &&
    String.fromCharCode(...signature.slice(8, 12)) === "WEBP"
  )
    return "image/webp"

  return null
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result)
      else reject(new Error("The embedded image could not be encoded."))
    }
    reader.onerror = () => reject(new Error("The embedded image could not be read."))
    reader.readAsDataURL(blob)
  })
}

/**
 * Rewrites image sources only for the selected campus. The browser can still
 * display public cross-origin images normally, but they never receive a JWT.
 */
export async function inlineLearningPathHtmlImages(
  html: string,
  campusBaseUrl: string,
  documentPath: string,
  fetchAsset: HtmlImageAssetFetcher,
  signal?: AbortSignal,
): Promise<string> {
  if (!html || signal?.aborted || !/<img(?:\s|>)/i.test(html)) return html

  const campus = new URL(campusBaseUrl.endsWith("/") ? campusBaseUrl : `${campusBaseUrl}/`)
  const rawDocumentPath = documentPath.replace(/^\/+/, "")
  const campusPath = campus.pathname.slice(1)
  const relativeDocumentPath =
    campusPath && rawDocumentPath.startsWith(campusPath)
      ? rawDocumentPath.slice(campusPath.length)
      : rawDocumentPath
  const documentUrl = new URL(relativeDocumentPath, campus)
  const document = new DOMParser().parseFromString(html, "text/html")
  const baseReference = document.querySelector("base[href]")?.getAttribute("href")
  let baseUrl = documentUrl
  if (baseReference) {
    try {
      baseUrl = new URL(baseReference, documentUrl)
    } catch {
      // An invalid base element must not hide the document content.
    }
  }

  const images = Array.from(document.querySelectorAll<HTMLImageElement>("img[src]")).slice(
    0,
    MAX_INLINE_IMAGES,
  )
  let nextIndex = 0
  let changed = false

  function setPublicFallback(image: HTMLImageElement, absoluteUrl: string): void {
    if (image.getAttribute("src") !== absoluteUrl) {
      image.setAttribute("src", absoluteUrl)
      changed = true
    }
  }

  async function processImages(): Promise<void> {
    while (nextIndex < images.length && !signal?.aborted) {
      const image = images[nextIndex++]
      if (!image) continue

      const target = resolveImageTarget(image.getAttribute("src") ?? "", baseUrl, campus)
      if (!target) continue

      try {
        const blob = await fetchAsset(target.path, signal)
        const mime = await supportedImageMime(blob)
        if (!mime) {
          setPublicFallback(image, target.absoluteUrl)
          continue
        }

        const dataUrl = await blobToDataUrl(
          blob.type.toLowerCase() === mime ? blob : new Blob([blob], { type: mime }),
        )
        if (signal?.aborted) return

        image.setAttribute("src", dataUrl)
        changed = true
        image.removeAttribute("srcset")
        if (image.parentElement?.tagName.toLowerCase() === "picture") {
          for (const source of image.parentElement.querySelectorAll("source")) {
            source.removeAttribute("srcset")
          }
        }
      } catch {
        if (signal?.aborted) return
        // Public images can still load from the campus rather than the app origin.
        setPublicFallback(image, target.absoluteUrl)
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(MAX_CONCURRENT_IMAGES, images.length) }, () => processImages()),
  )
  if (signal?.aborted) return html

  return changed ? document.documentElement.outerHTML : html
}
