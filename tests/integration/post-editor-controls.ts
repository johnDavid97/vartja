import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { chromium, expect, type Browser } from "@playwright/test";
import { getPayload, type Payload } from "payload";
import config from "../../payload.config";

assert(/^\/sammen_posts_design_test_\d+_[a-f0-9]+$/.test(new URL(process.env.DATABASE_URL || "").pathname), "Disposable posts-design database required");
const baseURL = process.env.TEST_BASE_URL!;
let payload: Payload | undefined;
let browser: Browser | undefined;
let userId: number | undefined;
let postId: number | undefined;
try {
  payload = await getPayload({ config });
  assert.equal((await payload.count({ collection: "posts" })).totalDocs, 0, "Empty disposable posts list required");
  const email = `controls-${randomBytes(8).toString("hex")}@example.test`;
  const password = randomBytes(24).toString("hex");
  userId = (await payload.create({ collection: "users", data: { name: "Controls test", email, password } })).id;
  browser = await chromium.launch();
  const context = await browser.newContext({ baseURL, locale: "nb-NO", viewport: { width: 1440, height: 1000 } });
  assert((await context.request.post("/api/users/login", { headers: { Origin: baseURL }, data: { email, password } })).ok());
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto("/admin/collections/posts");
    await expect(page.locator('.list-header a[href*="/admin/collections/posts/create"]')).toBeVisible();
    await expect(page.locator('.no-results__actions')).toBeHidden();
    await expect(page.locator('a[href*="/admin/collections/posts/create"]:visible')).toHaveCount(1);
  }
  await page.goto("/admin/collections/posts/create");
  await expect(page.getByRole("heading", { name: "Nytt innlegg", exact: true })).toBeVisible();
  await expect(page.locator(".wedding-preview")).toHaveCount(0);
  postId = (await payload.create({ collection: "posts", data: {
    title: "Controls regression", description: "Disposable content", _status: "published", visibility: "public",
    body: { root: { type: "root", version: 1, format: "", indent: 0, direction: null, children: [{
      type: "paragraph", version: 1, format: "", indent: 0, direction: null,
      children: [{ type: "text", version: 1, text: "Saved large text", format: 0, detail: 0, mode: "normal", style: "", $: { size: "large" } }],
    }, {
      type: "paragraph", version: 1, format: "", indent: 0, direction: null,
      children: [{ type: "text", version: 1, text: "List command proof", format: 0, detail: 0, mode: "normal", style: "" }],
    }] } },
  } })).id;
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`/admin/collections/posts/${postId}`);
  const editor = page.locator('.post-visual-editor [contenteditable="true"]');
  await expect(editor.getByText("Saved large text", { exact: true })).toBeVisible();
  const originalSize = await editor.getByText("Saved large text", { exact: true }).evaluate((element) => getComputedStyle(element).fontSize);
  await expect(page.getByRole("button", { name: "textState dropdown", exact: true })).toHaveCount(0);
  await expect(page.locator(".wedding-preview")).toHaveCount(0);
  const lists = page.locator('[data-toolbar-group-key="postLists"]');
  await expect(lists.locator("button")).toHaveCount(2);
  await expect(page.getByRole("button", { name: "text dropdown", exact: true })).toBeVisible();
  await editor.getByText("List command proof", { exact: true }).click();
  await lists.getByRole("button", { name: "Punktliste", exact: true }).click();
  await expect(editor.locator("ul li").filter({ hasText: "List command proof" })).toBeVisible();
  await lists.getByRole("button", { name: "Nummerert liste", exact: true }).click();
  await expect(editor.locator("ol li").filter({ hasText: "List command proof" })).toBeVisible();
  await page.getByRole("button", { name: "text dropdown", exact: true }).click();
  await expect(page.locator('.fixed-toolbar__dropdown-items button').filter({ hasText: /^(Usortert liste|Ordnet Liste)$/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(650); // Payload serializes editor changes during idle time.
  const saved = page.waitForResponse((response) => response.url().includes(`/api/posts/${postId}`) && response.request().method() === "PATCH");
  await page.getByRole("button", { name: "Publiser endringer", exact: true }).click();
  assert((await saved).ok(), "Editor changes must save");
  await page.reload();
  await expect(editor.getByText("Saved large text", { exact: true })).toHaveCSS("font-size", originalSize);
  await expect(editor.locator("ol li").filter({ hasText: "List command proof" })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(lists.locator("button").nth(0)).toBeVisible();
  await expect(lists.locator("button").nth(1)).toBeVisible();
  assert.deepEqual(errors, [], "Editor must not throw browser errors");
  console.log("PASS: single create-post action, removed placeholders, standalone list commands and preserved text styling on desktop/mobile.");
} finally {
  await browser?.close();
  if (payload) {
    if (postId) await payload.delete({ collection: "posts", id: postId });
    if (userId) await payload.delete({ collection: "users", id: userId });
    await payload.destroy();
  }
}
// Match the other standalone Payload browser suites: exit only after awaited
// cleanup succeeds. An assertion or cleanup error skips this successful exit.
process.exit(0);
