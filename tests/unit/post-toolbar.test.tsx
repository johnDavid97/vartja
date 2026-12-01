import { describe, expect, it, vi } from "vitest";

type Group = { key: string };
type Feature = {
  toolbarFixed?: { groups: Group[] };
  toolbarInline?: { groups: Group[] };
  slashMenu?: object;
  plugins?: object[];
  nodes?: object[];
};
const captured = vi.hoisted(() => ({
  configure: undefined as undefined | ((args: { resolvedFeatures: Map<string, Feature> }) => unknown),
}));
vi.mock("@payloadcms/richtext-lexical/client", () => ({
  createClientFeature: (configure: typeof captured.configure) => {
    captured.configure = configure;
    return {};
  },
}));
vi.mock("@/components/admin/editor/insert-block", () => ({ insertSidebarBlock: vi.fn() }));
vi.mock("@/components/admin/editor/PostEditorProvider", () => ({
  POST_BLOCK_MIME: "application/x-test-post-block",
  usePostEditor: vi.fn(),
}));
import "@/components/admin/editor/SidebarBlocksFeature.client";

describe("post toolbar", () => {
  it("removes the whole text-state dropdown but preserves its formatting support", () => {
    const original: Feature = {
      toolbarFixed: { groups: [{ key: "textState" }] },
      toolbarInline: { groups: [{ key: "textState" }] },
      plugins: [{}],
      nodes: [{}],
    };
    const features = new Map([["textState", original]]);
    captured.configure!({ resolvedFeatures: features });
    const updated = features.get("textState")!;
    expect(updated.toolbarFixed?.groups).toEqual([]);
    expect(updated.plugins).toBe(original.plugins);
    expect(updated.nodes).toBe(original.nodes);
    expect(updated.toolbarInline).toBe(original.toolbarInline);
    expect(original.toolbarFixed?.groups).toEqual([{ key: "textState" }]);
    expect(updated).not.toBe(original);
  });

  it("leaves neighbouring controls intact and preserves sidebar-only insertion", () => {
    const kept = [{ key: "format" }, { key: "align" }, { key: "textFormat" }, { key: "link" }];
    const original: Feature = {
      toolbarFixed: { groups: [...kept, ...["add", "blocks", "inlineBlocks"].map((key) => ({ key }))] },
      slashMenu: {},
    };
    const features = new Map([["controls", original], ["withoutToolbar", { plugins: [{}] }]]);
    captured.configure!({ resolvedFeatures: features });
    expect(features.get("controls")?.toolbarFixed?.groups).toEqual(kept);
    expect(features.get("controls")?.slashMenu).toBeUndefined();
    expect(original.toolbarFixed?.groups).toHaveLength(7);
    expect(original.slashMenu).toEqual({});
    expect(features.get("withoutToolbar")?.plugins).toHaveLength(1);
  });
});
