const prefix = "custom-book-landing-";
export const campaignVariants = {
  [prefix + "launch"]: { a: "Original diagonal", b: "Reverse diagonal" },
  [prefix + "author"]: { a: "Classic portrait", b: "Framed portrait" },
  [prefix + "storybook"]: { a: "Layered paper", b: "Two-colour print", c: "Stepped colour blocks" },
};

export const variantTag = (variant) => `#lp-variant-${variant}`;
export const isVariantTag = (name) => /^#lp-variant-[abc]$/.test(name);

export function variantFromTags(template, tags = []) {
  const names = tags.map((tag) => typeof tag === "string" ? tag : tag.name);
  // Match the Ghost templates' priority if staff leave more than one tag.
  return ["b", "c", "a"].find((id) => campaignVariants[template]?.[id] && names.includes(variantTag(id))) || "";
}

export function chooseLookVariant(template, { key, choice, saved, recent = [] }) {
  const options = campaignVariants[template];
  if (!options) return "";
  if (Object.hasOwn(options, choice)) return choice;
  // An empty saved variant is a legacy page. Its original style is permanent
  // too, unless staff explicitly choose another treatment.
  if (saved === "" || Object.hasOwn(options, saved)) return saved;

  const candidates = Object.keys(options).filter((id) => id !== recent[0]);
  const counts = Object.fromEntries(candidates.map((id) => [id, 0]));
  for (const id of recent) {
    if (Object.hasOwn(counts, id)) counts[id]++;
  }
  const minimum = Math.min(...Object.values(counts));
  const eligible = candidates.filter((id) => counts[id] === minimum);

  // FNV-1a of the look and address, independent of the book's scene-set index.
  let hash = 2166136261;
  for (const char of `${template}/${key}`) hash = Math.imul(hash ^ char.codePointAt(0), 16777619);
  return eligible[((hash ^ (hash >>> 16)) >>> 0) % eligible.length];
}

export async function variantForNewPage(template, key, api) {
  if (!campaignVariants[template]) return "";
  const ids = Object.keys(campaignVariants[template]);
  const recentTags = ids.map((id) => "hash-lp-variant-" + id).join(",");
  const query = new URLSearchParams({
    filter: `custom_template:${template}+tag:[${recentTags}]`,
    include: "tags", fields: "id", order: "created_at desc", limit: ids.length * 3,
  });
  const { pages = [] } = await api(`/ghost/api/admin/pages/?${query}`).catch(() => ({}));
  return chooseLookVariant(template, { key, recent: pages.map((page) => variantFromTags(template, page.tags)) });
}
