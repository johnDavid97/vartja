"use client";

import { useEffect } from "react";
import { createClientFeature } from "@payloadcms/richtext-lexical/client";
import { useLexicalComposerContext } from "@payloadcms/richtext-lexical/lexical/react/LexicalComposerContext";
import {
  $getNearestNodeFromDOMNode, COMMAND_PRIORITY_HIGH, DRAGOVER_COMMAND, DROP_COMMAND,
} from "@payloadcms/richtext-lexical/lexical";
import { insertSidebarBlock } from "./insert-block";
import { POST_BLOCK_MIME, usePostEditor, type InsertTarget } from "./PostEditorProvider";

function SidebarDropPlugin() {
  const [editor] = useLexicalComposerContext();
  const { setEditor } = usePostEditor();

  useEffect(() => {
    setEditor(editor);
    return () => {
      setEditor((current) => current === editor ? null : current);
    };
  }, [editor, setEditor]);

  useEffect(() => {
    const isSidebarDrag = (event: DragEvent) =>
      editor.isEditable() && Boolean(event.dataTransfer?.types.includes(POST_BLOCK_MIME));

    const removeDragOver = editor.registerCommand(DRAGOVER_COMMAND, (event) => {
      if (!isSidebarDrag(event)) return false;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      return true;
    }, COMMAND_PRIORITY_HIGH);

    const removeDrop = editor.registerCommand(DROP_COMMAND, (event) => {
      if (!isSidebarDrag(event)) return false;
      const kind = event.dataTransfer?.getData(POST_BLOCK_MIME);
      if (kind !== "photo" && kind !== "poll" && kind !== "horizontalRule") return false;
      event.preventDefault();
      event.stopPropagation();
      let target: InsertTarget = { key: null, position: "after" };
      if (event.target instanceof Node) {
        const node = $getNearestNodeFromDOMNode(event.target)?.getTopLevelElement();
        const element = node ? editor.getElementByKey(node.getKey()) : null;
        if (node && element) {
          const rect = element.getBoundingClientRect();
          target = { key: node.getKey(), position: event.clientY < rect.top + rect.height / 2 ? "before" : "after" };
        }
      }
      insertSidebarBlock(editor, kind, target);
      return true;
    }, COMMAND_PRIORITY_HIGH);

    return () => { removeDragOver(); removeDrop(); };
  }, [editor]);

  return null;
}

export const SidebarBlocksFeatureClient = createClientFeature(({ resolvedFeatures }) => {
  // Keep nodes/renderers and existing text-size state, but omit its toolbar button.
  // The sidebar remains the only insertion menu. Clone entries so other editors are unaffected.
  for (const [key, feature] of resolvedFeatures) {
    resolvedFeatures.set(key, {
      ...feature,
      slashMenu: undefined,
      toolbarFixed: feature.toolbarFixed ? {
        groups: feature.toolbarFixed.groups
          .filter((group) => !["add", "blocks", "inlineBlocks", "textState"].includes(group.key))
          .map((group) => key === "orderedList" || key === "unorderedList" ? {
            type: "buttons" as const,
            key: "postLists",
            order: 26,
            // Reuse Payload's commands, labels and active-state detection.
            items: group.items.map((item) => {
              const Icon = item.ChildComponent;
              return {
                ...item,
                // Payload treats order=0 as unset, so use positive sort positions.
                order: key === "unorderedList" ? 1 : 2,
                ChildComponent: () => <>
                  {Icon && <Icon />}
                  <span className="post-toolbar-label">
                    {key === "unorderedList" ? "Punktliste" : "Nummerert liste"}
                  </span>
                </>,
              };
            }),
          } : group),
      } : undefined,
    });
  }
  return { plugins: [{ Component: SidebarDropPlugin, position: "normal" }] };
});
