const installedLandingDomain = "";

// Native Ghost Koenig/Lexical cards. Staff edit these in the ordinary editor.
export const escapeHTML = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        char
      ],
  );
export const text = (value) => ({
  type: "text",
  version: 1,
  text: value,
  format: 0,
  detail: 0,
  mode: "normal",
  style: "",
});
export const paragraph = (value) => ({
  type: "paragraph",
  version: 1,
  format: "",
  indent: 0,
  direction: null,
  children: value ? [text(value)] : [],
});
export const heading = (value, tag = "h2") => ({
  type: "heading",
  version: 1,
  tag,
  format: "",
  indent: 0,
  direction: null,
  children: [text(value)],
});
export const button = (label, url) => ({
  type: "button",
  version: 1,
  alignment: "left",
  buttonText: label,
  buttonUrl: url,
});
export const toggle = (title, content) => ({
  type: "toggle",
  version: 1,
  heading: escapeHTML(title),
  content: `<p>${escapeHTML(content)}</p>`,
});
export const header = ({
  title,
  description = "",
  image = "",
  cta = "",
  url = "",
  layout = "split",
  background = "#ffffff",
}) => ({
  type: "header",
  version: 2,
  header: escapeHTML(title),
  subheader: description,
  backgroundImageSrc: image,
  backgroundImageWidth: image ? 900 : null,
  backgroundImageHeight: image ? 900 : null,
  backgroundColor: background,
  backgroundSize: "contain",
  textColor: "#25231f",
  alignment: "left",
  layout: image ? layout : "wide",
  swapped: false,
  size: "small",
  style: "light",
  buttonEnabled: Boolean(cta && url),
  buttonText: cta,
  buttonUrl: url,
  buttonColor: "#cf4c28",
  buttonTextColor: "#ffffff",
  accentColor: "#cf4c28",
});
export const product = (book) => ({
  type: "product",
  version: 1,
  productImageSrc: book.cover,
  productImageWidth: 900,
  productImageHeight: 900,
  productTitle: escapeHTML(book.title),
  productDescription: `<p>${escapeHTML(book.price ? `សៀវភៅក្រដាស ${book.price} · PDF ឥតគិតថ្លៃ` : "PDF ភាសាខ្មែរ · ឥតគិតថ្លៃ")}</p>`,
  productRatingEnabled: false,
  productStarRating: 0,
  productButtonEnabled: true,
  productButton: "មើលសៀវភៅ",
  productUrl: installedLandingDomain ? `https://${book.slug}.${installedLandingDomain}/` : `/${book.slug}/`,
});
export const document = (children) =>
  JSON.stringify({
    root: {
      type: "root",
      version: 1,
      format: "",
      indent: 0,
      direction: null,
      children,
    },
  });

export const bulletList = (values) => ({
  type: "list",
  version: 1,
  listType: "bullet",
  tag: "ul",
  start: 1,
  format: "",
  indent: 0,
  direction: null,
  children: values.map((value, index) => ({
    type: "listitem",
    version: 1,
    value: index + 1,
    format: "",
    indent: 0,
    direction: null,
    children: [text(value)],
  })),
});

// Building blocks for the alternative book looks. Every block is still a
// native card: a product card without an image becomes a "format" card, a
// numbered list becomes topic cards and a callout becomes the audience panel.
export const formatCard = ({ title, price, detail, cta, url }) => ({
  type: "product",
  version: 1,
  productImageSrc: "",
  productImageWidth: null,
  productImageHeight: null,
  productTitle: escapeHTML(title),
  productDescription: `<p><strong>${escapeHTML(price)}</strong></p><p>${escapeHTML(detail)}</p>`,
  productRatingEnabled: false,
  productStarRating: 0,
  productButtonEnabled: true,
  productButton: cta,
  productUrl: url,
});
export const numberedTopics = (items) => ({
  type: "list",
  version: 1,
  listType: "number",
  tag: "ol",
  start: 1,
  format: "",
  indent: 0,
  direction: null,
  children: items.map(([title, description], index) => ({
    type: "listitem",
    version: 1,
    value: index + 1,
    format: "",
    indent: 0,
    direction: null,
    children: [
      { ...text(title), format: 1 },
      { type: "linebreak", version: 1 },
      text(description),
    ],
  })),
});
export const callout = (title, body) => ({
  type: "callout",
  version: 1,
  calloutText: `<p><strong>${escapeHTML(title)}</strong><br>${escapeHTML(body)}</p>`,
  calloutEmoji: "",
  backgroundColor: "grey",
});
export const centeredButton = (label, url) => ({
  ...button(label, url),
  alignment: "center",
});
