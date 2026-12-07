// Estimate spine thickness from page count when spine artwork is unavailable.
export const BINDINGS = ['paperback', 'hardcover', 'cloth', 'booklet', 'magazine'];
export function physicalBook({binding = 'paperback', pageCount = null} = {}) {
  if (!BINDINGS.includes(binding)) throw Error('Choose a supported book binding.');
  if (pageCount !== null && (!Number.isInteger(pageCount) || pageCount < 1 || pageCount > 10000))
    throw Error('Enter a whole page count from 1 to 10,000, or leave it blank.');
  return {binding, pageCount};
}
export function thicknessRatio({binding = 'paperback', pageCount = null, spineRatio = null} = {}) {
  if (Number.isFinite(spineRatio) && spineRatio > 0) return Math.min(0.4, Math.max(0.002, spineRatio));
  const hard = ['hardcover', 'cloth'].includes(binding);
  const pages = pageCount ?? (['booklet', 'magazine'].includes(binding) ? 32 : 160);
  return Math.min(0.4, Math.max(0.002, (pages * 0.05 + (hard ? 5 : 0.6)) / 210));
}

// Both the local renderer and the wizard use the same scene names and availability.
const SCENES = {
  hero: "hero", heroPages: "hero-pages", heroFloat: "hero-float", duo: "duo", flatlay: "flatlay",
  stack: "stack", tablet: "tablet", tabletStand: "tablet-stand", phone: "phone", phoneFlat: "phone-flat",
  bookPhone: "book-phone", bookTablet: "book-tablet", bundle: "bundle",
  launchBook: "launch-book", launchStack: "launch-stack", launchTablet: "launch-tablet", storyPair: "story-pair", storyBook: "story-book",
};
const PRINT_SCENES = new Set(["stack", "launchStack"]);
export function mockupScenes(paperback = true) {
  return Object.entries(SCENES).filter(([scene]) => paperback || !PRINT_SCENES.has(scene));
}
