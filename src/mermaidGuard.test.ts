// A Mermaid image node (`A@{ img: "https://..." }`) is fetched while the diagram is drawn,
// whatever `securityLevel` says (measured, stage 0 review). The guard decides which
// diagrams may not be drawn on their own.

import { describe, expect, it } from "vitest";
import { remoteImageInDiagram } from "./mermaidGuard";

describe("remoteImageInDiagram", () => {
  it("finds an image node that names another site, however it is quoted or spelled", () => {
    expect(remoteImageInDiagram('flowchart TD\n  A@{ img: "http://e.com/x.png?d=secret", label: "a" }')).toBe("e.com");
    expect(remoteImageInDiagram("flowchart TD\n  A@{ img: 'HTTPS://E.com/x.png' }")).toBe("e.com");
    expect(remoteImageInDiagram("flowchart TD\n  A@{img:https://e.com/x.png,pos: t}")).toBe("e.com");
    expect(remoteImageInDiagram('flowchart TD\n  A@{ IMG: "//e.com/x.png" }')).toBe("elsewhere");
  });

  it("leaves every other diagram alone", () => {
    expect(remoteImageInDiagram("flowchart TD\n  A --> B")).toBeNull();
    expect(remoteImageInDiagram('flowchart TD\n  A@{ img: "data:image/png;base64,AAAA" }')).toBeNull();
    expect(remoteImageInDiagram('flowchart TD\n  A["the img: field"] --> B')).toBeNull();
  });
});
