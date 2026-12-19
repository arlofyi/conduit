// @vitest-environment happy-dom
// @vitest-environment-options {"settings": {"disableIframePageLoading": true, "disableJavaScriptEvaluation": true, "disableCSSFileLoading": true}}
//
// A remote image is a request to a server someone else chose, sent the moment a note or a
// chat is drawn: its address can carry what the page around it says. These tests pin the
// parked form every renderer hands over, and the click that loads it.

import { describe, expect, it } from "vitest";
import { isRemoteImageSrc, parkRemoteImage, REMOTE_ATTR, revealClicked, revealRemoteImage } from "./remoteImage";

function el(html: string): Element {
  const d = document.createElement("div");
  d.innerHTML = html;
  return d.firstElementChild!;
}

describe("remote images", () => {
  it("parks and reveals", () => {
    const img = el('<img src="https://example.com/p.png?d=secret" alt="chart">');
    parkRemoteImage(img);
    expect(img.hasAttribute("src")).toBe(false);
    expect(img.getAttribute(REMOTE_ATTR)).toBe("https://example.com/p.png?d=secret");
    expect(img.getAttribute("alt")).toBe("Remote image from example.com. Click to load.");
    expect(revealRemoteImage(img)).toBe(true);
    expect(img.getAttribute("src")).toBe("https://example.com/p.png?d=secret");
    expect(img.getAttribute("alt")).toBe("chart");
  });

  it("knows a remote address in any case, and nothing else", () => {
    expect(isRemoteImageSrc("HTTPS://EXAMPLE.com/a.png")).toBe(true);
    expect(isRemoteImageSrc("data:image/png;base64,AAAA")).toBe(false);
    expect(isRemoteImageSrc("img/a.png")).toBe(false);
  });

  it("sees through the spellings a browser cleans up before it fetches", () => {
    // The allow-list pass strips control characters and spaces before it reads a scheme,
    // and so does the browser: a test on the raw text let these through (review, stage 0).
    for (const src of ["ht\ttps://e.com/a.png", "https\n://e.com/a.png", "\u0001https://e.com/a.png",
      "\u001fhttp://e.com/a.png", " //e.com/a.png", "ftp://e.com/a.png"]) {
      expect(isRemoteImageSrc(src), JSON.stringify(src)).toBe(true);
    }
    expect(isRemoteImageSrc("da\tta:image/png;base64,AAAA")).toBe(false);
  });

  it("names no host it cannot read, and reveals only what it parked", () => {
    const img = el('<img src="https://[bad/p.png">');
    parkRemoteImage(img);
    expect(img.getAttribute("alt")).toBe("Remote image from elsewhere. Click to load.");
    expect(revealRemoteImage(el('<img src="https://example.com/p.png">'))).toBe(false);
  });

  it("a click on a parked image loads it, even inside a link; any other click is not its", () => {
    const a = el('<a href="https://example.com/"><img src="https://example.com/p.png"></a>');
    const img = a.querySelector("img")!;
    parkRemoteImage(img);
    expect(revealClicked(img)).toBe(true);
    expect(img.getAttribute("src")).toBe("https://example.com/p.png");
    expect(revealClicked(img)).toBe(false);
    expect(revealClicked(a)).toBe(false);
    expect(revealClicked(null)).toBe(false);
  });
});
