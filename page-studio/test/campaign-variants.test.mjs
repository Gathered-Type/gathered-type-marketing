import assert from "node:assert/strict";
import { test } from "node:test";
import { campaignVariants, chooseLookVariant, variantForNewPage, variantFromTags, variantTag } from "../public/campaign-variants.mjs";
import { pageBuilders } from "../public/book-pages.mjs";
import { shareInput } from "../public/social-image.mjs";

const launch = "custom-book-landing-launch";
const author = "custom-book-landing-author";
const story = "custom-book-landing-storybook";

test("automatic variants are deterministic, spread out, and independent of the scene index", () => {
  for (const [template, options] of Object.entries(campaignVariants)) {
    const ids = Object.keys(options);
    const byScene = Array.from({ length: 4 }, () => new Set());
    const counts = Object.fromEntries(ids.map((id) => [id, 0]));
    for (let n = 0; n < 300; n++) {
      const key = "sample-book-" + n;
      const variant = chooseLookVariant(template, { key });
      assert.equal(variant, chooseLookVariant(template, { key }));
      byScene[[...key].reduce((n, c) => n + c.charCodeAt(0), 0) % 4].add(variant);
      counts[variant]++;
    }
    for (const seen of byScene) assert.equal(seen.size, ids.length);
    for (const count of Object.values(counts)) assert.ok(Math.abs(count - 300 / ids.length) < 35);

    const recent = [];
    for (let n = 0; n < 30; n++) {
      const next = chooseLookVariant(template, { key: "book-" + n, recent: recent.slice(0, ids.length * 3) });
      assert.notEqual(next, recent[0]);
      recent.unshift(next);
    }
    for (const id of ids) assert.ok(Math.abs(recent.filter((variant) => variant === id).length - 30 / ids.length) <= 1);
  }
});

test("the saved tag wins over new page history and renames, and staff can override it", () => {
  assert.equal(chooseLookVariant(story, { key: "renamed", saved: "b", recent: ["b", "b"] }), "b");
  assert.equal(chooseLookVariant(story, { key: "renamed", saved: "b", choice: "c" }), "c");
  assert.equal(chooseLookVariant(story, { key: "legacy", saved: "" }), "");
  assert.equal(chooseLookVariant(story, { key: "legacy", saved: "", choice: "a" }), "a");
  assert.equal(chooseLookVariant(author, { key: "book", saved: "a", choice: "c" }), "a");
  assert.equal(chooseLookVariant("custom-book-landing-bento", { key: "book", choice: "b" }), "");
  assert.equal(variantFromTags(story, [{ name: variantTag("c") }]), "c");
  assert.equal(variantFromTags(launch, [variantTag("c")]), "");
  assert.equal(variantFromTags(story, ["#english"]), "");
  assert.equal(shareInput({ title: "Book", custom_excerpt: "Summary", custom_template: story, tags: [variantTag("b")] }).variant, "b");
  assert.equal(shareInput({ title: "Book", custom_excerpt: "Summary", custom_template: story }).variant, "");
});

test("creation reads a bounded same-look history and falls back to the stable choice", async () => {
  const key = "sample";
  const result = await variantForNewPage(story, key, async (path) => {
    const url = new URL(path, "https://studio.test");
    assert.equal(url.searchParams.get("limit"), "9");
    assert.equal(url.searchParams.get("order"), "created_at desc");
    assert.match(url.searchParams.get("filter"), /custom_template:custom-book-landing-storybook\+tag:/);
    return { pages: [{ tags: [{ name: variantTag("a") }] }, { tags: [{ name: variantTag("b") }] }] };
  });
  assert.equal(result, "c");
  const unavailable = async () => { throw Error("Offline"); };
  assert.equal(await variantForNewPage(story, key, unavailable), chooseLookVariant(story, { key }));
});

test("each book pose is independent of the treatment and legacy content keeps its original pose", () => {
  const book = {
    title: "Field Notes",
    author: "Sample Author",
    headline: "Field Notes",
    summary: "A book about observing the natural world.",
    price: "10",
    shop: "https://shop.example/field-notes/",
    pdf: "https://media.example/field-notes.pdf",
    cover: "https://media.example/field-notes.png",
    themes: [],
  };
  const setup = { related: [], image: (src) => ({ src, size: [1200, 1200] }), colors: { button: "#377697", tint: "#ecf3f7" } };
  for (const [template, options] of Object.entries(campaignVariants)) {
    const poses = new Set();
    for (let index = 0; index < 4; index++) {
      const builds = Object.keys(options).map((variant) => pageBuilders[template](book, { ...setup, index, variant }));
      for (const build of builds) assert.deepEqual(build, builds[0]);
      poses.add(builds[0][0].backgroundImageSrc);
    }
    assert.ok(poses.size > 1);
    assert.equal(pageBuilders[template](book, { ...setup, index: 3 })[0].backgroundImageSrc,
      template === story ? "story-book" : "launch-book");
  }
  const [hero, pdf] = pageBuilders[launch](book, { ...setup, index: 1, variant: "b" });
  assert.equal(hero.backgroundImageSrc, "launch-tablet");
  assert.equal(pdf.backgroundImageSrc, "tablet-stand");
});
