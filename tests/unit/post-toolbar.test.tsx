import { describe, expect, it, vi } from "vitest";

type Item = { key: string; order?: number; onSelect?: () => void; isActive?: () => boolean; label?: string };
type Group = { key: string; type?: string; order?: number; items?: Item[] };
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

  it("moves both native list items out of the text dropdown into adjacent buttons", () => {
    const ordered: Item = { key: "orderedList", label: "Numbered list", onSelect: vi.fn(), isActive: () => true };
    const unordered: Item = { key: "unorderedList", label: "Bullet list", onSelect: vi.fn(), isActive: () => false };
    const heading: Feature = { toolbarFixed: { groups: [{ key: "text", type: "dropdown", order: 25, items: [{ key: "h2" }] }] } };
    const orderedFeature: Feature = { toolbarFixed: { groups: [{ key: "text", type: "dropdown", items: [ordered] }] }, plugins: [{}], nodes: [{}] };
    const features = new Map<string, Feature>([
      ["orderedList", orderedFeature],
      ["unorderedList", { toolbarFixed: { groups: [{ key: "text", type: "dropdown", items: [unordered] }] } }],
      ["heading", heading],
    ]);
    captured.configure!({ resolvedFeatures: features });
    for (const [key, original, order] of [["unorderedList", unordered, 1], ["orderedList", ordered, 2]] as const) {
      const group = features.get(key)!.toolbarFixed!.groups[0];
      expect(group).toMatchObject({ key: "postLists", type: "buttons", order: 26 });
      expect(group.items![0]).toMatchObject({ ...original, order });
      expect(group.items![0].onSelect).toBe(original.onSelect);
      expect(group.items![0].isActive).toBe(original.isActive);
    }
    expect(features.get("heading")?.toolbarFixed).toEqual(heading.toolbarFixed);
    expect(features.get("orderedList")?.nodes).toBe(orderedFeature.nodes);
    expect(orderedFeature.toolbarFixed?.groups[0].key).toBe("text");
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
