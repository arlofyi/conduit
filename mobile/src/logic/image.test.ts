import { chatPictureName, imageDataUri, parsePictureDataUrl } from "./image";

describe("imageDataUri", () => {
  it("builds a data URI for allowlisted raster types", () => {
    expect(imageDataUri("image/png", "AAAA")).toBe("data:image/png;base64,AAAA");
    for (const t of ["image/jpeg", "image/gif", "image/webp"]) {
      expect(imageDataUri(t, "x")).toBe(`data:${t};base64,x`);
    }
  });
  it("refuses everything else", () => {
    expect(imageDataUri("image/svg+xml", "AAAA")).toBeNull();
    expect(imageDataUri("text/html", "AAAA")).toBeNull();
    expect(imageDataUri("image/png;foo", "AAAA")).toBeNull();
    expect(imageDataUri("image/png", null)).toBeNull();
    expect(imageDataUri("image/png", "")).toBeNull();
  });
});

describe("parsePictureDataUrl", () => {
  it("splits a picture data URL into type, payload and extension", () => {
    expect(parsePictureDataUrl("data:image/png;base64,AAAA")).toEqual({ mime: "image/png", base64: "AAAA", ext: "png" });
    expect(parsePictureDataUrl("data:image/jpeg;base64,/9j/")).toEqual({ mime: "image/jpeg", base64: "/9j/", ext: "jpg" });
    expect(parsePictureDataUrl("data:image/webp;base64,")?.ext).toBe("webp");
  });
  it("round-trips what a chat image is drawn from", () => {
    const uri = imageDataUri("image/gif", "R0lG")!;
    expect(parsePictureDataUrl(uri)).toEqual({ mime: "image/gif", base64: "R0lG", ext: "gif" });
  });
  it("refuses anything that is not a base64 picture", () => {
    expect(parsePictureDataUrl("data:text/html;base64,AAAA")).toBeNull();
    expect(parsePictureDataUrl("https://example.com/a.png")).toBeNull();
    expect(parsePictureDataUrl("data:image/png,AAAA")).toBeNull();
  });
});

describe("chatPictureName", () => {
  it("carries the right extension, so a saved or shared picture opens", () => {
    expect(chatPictureName("image/png")).toBe("chat-picture.png");
    expect(chatPictureName("image/jpeg")).toBe("chat-picture.jpg");
    expect(chatPictureName("image/webp")).toBe("chat-picture.webp");
  });
});
