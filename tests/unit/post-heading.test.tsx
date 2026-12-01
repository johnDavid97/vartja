import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import PostHeading from "@/components/admin/PostHeading";

const state = vi.hoisted(() => ({ id: undefined as number | undefined, status: "draft", modified: false }));
vi.mock("@payloadcms/ui", () => ({
  useDocumentInfo: () => ({ id: state.id, data: { _status: state.status } }),
  useFormModified: () => state.modified,
}));

describe("PostHeading", () => {
  beforeEach(() => {
    state.id = undefined;
    state.status = "draft";
    state.modified = false;
  });

  it("shows an unsaved post without the unfinished preview button", () => {
    const html = renderToStaticMarkup(<PostHeading />);
    expect(html).toContain("Nytt innlegg");
    expect(html).toContain("Utkast – ikke lagret");
    expect(html).not.toMatch(/Forhåndsvis|Kommer|<button|wedding-preview/);
  });

  it.each([
    ["draft", false, "Utkast", false],
    ["published", false, "Publisert", true],
    ["published", true, "Ulagrede endringer", false],
    ["draft", true, "Ulagrede endringer", false],
  ])("preserves saved post status: %s, modified=%s", (status, modified, label, highlighted) => {
    state.id = 1;
    state.status = status;
    state.modified = modified;
    const html = renderToStaticMarkup(<PostHeading />);
    expect(html).toContain("Rediger innlegg");
    expect(html).toContain('role="status"');
    expect(html).toContain(label);
    expect(html.includes("wedding-status--published")).toBe(highlighted);
    expect(html).not.toMatch(/Forhåndsvis|Kommer|<button|wedding-preview/);
  });
});
