import { describe, expect, it, vi } from "vitest"

import { inlineLearningPathHtmlImages } from "@/services/learningPaths/HtmlImageAssetResolver"

function htmlImageSource(html: string): string | null {
  return (
    new DOMParser().parseFromString(html, "text/html").querySelector("img")?.getAttribute("src") ??
    null
  )
}

describe("learning path HTML image assets", () => {
  it("embeds an authenticated same-campus image without exposing the token or app host", async () => {
    const fetchAsset = vi.fn(async () => new Blob(["image-data"], { type: "image/png" }))
    const result = await inlineLearningPathHtmlImages(
      '<!doctype html><html><body><img src="/r/document/files/image-uuid/view?cid=14&amp;sid=0"></body></html>',
      "https://testing29.beeznest.com/",
      "/r/document/files/document-uuid/view?cid=14",
      fetchAsset,
    )

    expect(fetchAsset).toHaveBeenCalledTimes(1)
    expect(fetchAsset).toHaveBeenCalledWith(
      "r/document/files/image-uuid/view?cid=14&sid=0",
      undefined,
    )
    expect(htmlImageSource(result)).toMatch(/^data:image\/png;base64,/)
    expect(result).not.toContain("Bearer ")
  })

  it("never sends an authenticated request for an off-campus image", async () => {
    const fetchAsset = vi.fn(async () => new Blob(["image-data"], { type: "image/png" }))
    const result = await inlineLearningPathHtmlImages(
      '<html><body><img src="https://external.example/image.png"><img src="data:image/png;base64,YQ=="></body></html>',
      "https://testing29.beeznest.com/",
      "/r/document/files/uuid/view",
      fetchAsset,
    )

    expect(fetchAsset).not.toHaveBeenCalled()
    expect(result).toContain("https://external.example/image.png")
  })

  it("uses the campus URL instead of the Capacitor origin when an image cannot be fetched", async () => {
    const fetchAsset = vi.fn(async () => {
      throw new Error("Network unavailable")
    })
    const result = await inlineLearningPathHtmlImages(
      '<html><body><img src="/r/document/files/photo/view"></body></html>',
      "https://testing29.beeznest.com/",
      "/r/document/files/page/view",
      fetchAsset,
    )

    expect(htmlImageSource(result)).toBe(
      "https://testing29.beeznest.com/r/document/files/photo/view",
    )
  })

  it("preserves a campus URL path prefix and removes responsive sources after inlining", async () => {
    const fetchAsset = vi.fn(async () => new Blob(["image-data"], { type: "image/jpeg" }))
    const result = await inlineLearningPathHtmlImages(
      '<html><body><picture><source srcset="/chamilo/image-large.jpg"><img src="/chamilo/image-small.jpg" srcset="/chamilo/image-large.jpg 2x"></picture></body></html>',
      "https://campus.example/chamilo/",
      "/chamilo/r/document/files/page/view",
      fetchAsset,
    )
    const document = new DOMParser().parseFromString(result, "text/html")

    expect(fetchAsset).toHaveBeenCalledWith("image-small.jpg", undefined)
    expect(document.querySelector("img")?.getAttribute("src")).toMatch(/^data:image\/jpeg;base64,/)
    expect(document.querySelector("img")?.hasAttribute("srcset")).toBe(false)
    expect(document.querySelector("source")?.hasAttribute("srcset")).toBe(false)
  })

  it("does not inline HTML returned instead of an image", async () => {
    const result = await inlineLearningPathHtmlImages(
      '<html><body><img src="/protected-image"></body></html>',
      "https://campus.example/",
      "/document/view",
      async () => new Blob(["<html>Sign in</html>"], { type: "text/html" }),
    )

    expect(htmlImageSource(result)).toBe("https://campus.example/protected-image")
    expect(result).not.toContain("data:text/html")
  })

  it("does not start a request when navigation has already been cancelled", async () => {
    const controller = new AbortController()
    controller.abort()
    const html = '<html><body><img src="/r/document/files/photo/view"></body></html>'
    const fetchAsset = vi.fn(async () => new Blob(["image-data"], { type: "image/png" }))

    expect(
      await inlineLearningPathHtmlImages(
        html,
        "https://campus.example/",
        "/document/view",
        fetchAsset,
        controller.signal,
      ),
    ).toBe(html)
    expect(fetchAsset).not.toHaveBeenCalled()
  })
})
