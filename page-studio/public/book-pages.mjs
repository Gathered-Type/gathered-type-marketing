// Book landing pages as native Ghost cards. The builders run in Node and in
// the browser for the new-book wizard.
//
// Every builder takes (book, ctx):
//   book  {title, headline, author, summary, price, shop, pdf, englishAudio,
//          cover, introHeading, intro, themes, audience, closing, sources}
//   ctx   {related: books for "other books" cards, index: rotates mockup
//          scenes, image(...scenes) -> {src, size: [w, h]} | null,
//          colors: palette, variant: saved campaign variant (optional)}
import {
  header,
  paragraph,
  heading,
  button,
  product,
  document,
  formatCard,
  numberedTopics,
  callout,
  centeredButton,
  toggle,
  escapeHTML as esc,
} from "./cards.mjs";

// Audio accepts {url, language} or a legacy englishAudio URL.
const audioOf = (book) =>
  book.audio?.url ? book.audio : book.englishAudio ? { url: book.englishAudio, language: "en" } : null;
const AUDIO_TEXT = {
  en: {
    price: "ភាសាអង់គ្លេស",
    detail: "ស្ដាប់ពីអ្នកបោះពុម្ពដើម។",
    gated: "ភាសាអង់គ្លេស ពីអ្នកបោះពុម្ពដើម។",
    showcase: "សៀវភៅជាសំឡេងភាសាអង់គ្លេស ពីអ្នកបោះពុម្ពដើម។ ស្ដាប់នៅពេលធ្វើដំណើរ ឬពេលសម្រាក។",
    ctaTitle: "សៀវភៅជាសំឡេង · English",
    ctaText: "ស្ដាប់ពីអ្នកបោះពុម្ពដើម នៅពេលធ្វើដំណើរ ឬពេលសម្រាក។",
  },
  km: {
    price: "ភាសាខ្មែរ",
    detail: "ស្ដាប់សៀវភៅនេះជាភាសាខ្មែរ។",
    gated: "សៀវភៅជាសំឡេងភាសាខ្មែរ។",
    showcase: "ស្ដាប់សៀវភៅនេះជាភាសាខ្មែរ នៅពេលធ្វើដំណើរ ឬពេលសម្រាក។",
    ctaTitle: "សៀវភៅជាសំឡេង · ភាសាខ្មែរ",
    ctaText: "ស្ដាប់ជាភាសាខ្មែរ នៅពេលធ្វើដំណើរ ឬពេលសម្រាក។",
  },
};
const audioText = (book) => AUDIO_TEXT[audioOf(book)?.language === "km" ? "km" : "en"];

const sourceLinks = (book) => {
  const children = [];
  // Keep source links as normal editable rich text rather than an HTML card.
  const sources = book.sources || [];
  if (sources.length)
    children.push(heading("ប្រភពព័ត៌មាន", "h3"), {
      type: "paragraph",
      version: 1,
      format: "",
      indent: 0,
      direction: null,
      children: sources.flatMap((source, index) => [
        ...(index
          ? [
              {
                type: "text",
                version: 1,
                text: " · ",
                format: 0,
                detail: 0,
                mode: "normal",
                style: "",
              },
            ]
          : []),
        {
          type: "link",
          version: 1,
          format: "",
          indent: 0,
          direction: null,
          url: source.url,
          rel: "noopener",
          target: null,
          title: null,
          children: [
            {
              type: "text",
              version: 1,
              text: source.title,
              format: 0,
              detail: 0,
              mode: "normal",
              style: "",
            },
          ],
        },
      ]),
    });
  return children;
};
export const looks = {
  "custom-book-landing-tactile": "Tactile",
  "custom-book-landing-editorial": "Editorial",
  "custom-book-landing-night": "Night",
  "custom-book-landing-showcase": "Showcase",
  "custom-book-landing-spotlight": "Spotlight",
  "custom-book-landing-bento": "Bento",
  "custom-book-landing-split": "Split",
  "custom-book-landing-launch": "Launch",
  "custom-book-landing-author": "Author",
  "custom-book-landing-storybook": "Storybook",
};
const installedShop = "";
const shop = installedShop || globalThis.marketingBrand?.shop || "";
// Public PDF and audio buttons open the download form (theme landing-gate.js).
// The real links live in members-only call-to-action cards, which Ghost
// leaves out of pages served to visitors who are not signed in.
const GATE = { pdf: "#unlock-pdf", audio: "#unlock-audio" };
const MEMBERS_ONLY = {
  web: { nonMember: false, memberSegment: "status:free,status:-free" },
  email: { memberSegment: "status:free,status:-free" },
};
const gatedCards = (book) => [
  ...(book.pdf ? [{ ...cta({ title: "PDF ភាសាខ្មែរ", text: book.key ? "សៀវភៅពេញលេញ ជាឯកសារ PDF។" : "ប្ដូរតំណប៊ូតុងនេះ ទៅឯកសារ PDF ពិត។ កាតនេះបង្ហាញតែសមាជិកប៉ុណ្ណោះ។", cta: "ទាញយក PDF", url: book.key ? book.pdf : shop, color: "#1d1b19", layout: "minimal" }), visibility: MEMBERS_ONLY }] : []),
  ...(audioOf(book)
    ? [{ ...cta({ title: "សៀវភៅជាសំឡេង", text: book.key ? audioText(book).gated : "ប្ដូរតំណនេះ ទៅឯកសារសំឡេង (.mp3) ឬទំព័រស្ដាប់។ លុបកាតនេះ ប្រសិនបើមិនមាន។", cta: "ស្ដាប់", url: book.key ? audioOf(book).url : shop, color: "#1d1b19", layout: "minimal" }), visibility: MEMBERS_ONLY }]
    : []),
];
const lookHeader = ({ title, tagline, summary, author, pdf, cta, url, image }) =>
  ({
    ...header({
      title,
      description: [
        tagline && `<strong>${esc(tagline)}</strong>`,
        esc(summary),
        author && `<br>${esc(author)}`,
        pdf && `<a href="${esc(pdf)}">អាន PDF ឥតគិតថ្លៃ</a>`,
      ]
        .filter(Boolean)
        .join("<br>"),
      image,
      cta,
      url,
    }),
    layout: "split",
    swapped: true,
  });
const formats = (book) => [
  heading("ជ្រើសរើសរបៀបអាន"),
  ...(book.price
    ? [
        formatCard({
          title: "សៀវភៅក្រដាស",
          price: book.price,
          detail: "សៀវភៅបោះពុម្ពភាសាខ្មែរ។",
          cta: "ទិញនៅហាងសៀវភៅ",
          url: book.shop,
        }),
      ]
    : []),
  ...(book.pdf
    ? [
        formatCard({
          title: "PDF ភាសាខ្មែរ",
          price: "ឥតគិតថ្លៃ",
          detail: "បញ្ចូលអ៊ីមែល ឬលេខទូរស័ព្ទ ហើយទាញយកភ្លាមៗ។",
          cta: "អាន PDF",
          url: GATE.pdf,
        }),
      ]
    : []),
  ...(audioOf(book)
    ? [
        formatCard({
          title: "សៀវភៅជាសំឡេង",
          price: audioText(book).price,
          detail: audioText(book).detail,
          cta: "ស្ដាប់",
          url: GATE.audio,
        }),
      ]
    : []),
];
const lookPage = (book, ctx) => [
  lookHeader({
    title: book.title,
    tagline: book.headline !== book.title && book.headline,
    summary: book.summary,
    author: book.author,
    pdf: book.price && book.pdf && GATE.pdf,
    cta: book.price ? `ទិញសៀវភៅ · ${book.price}` : "អាន PDF ឥតគិតថ្លៃ",
    url: book.price ? book.shop : GATE.pdf,
    image: book.cover,
  }),
  ...formats(book),
  ...gatedCards(book),
  heading(book.introHeading),
  paragraph(book.intro),
  heading("អ្វីដែលអ្នកនឹងស្វែងយល់"),
  numberedTopics(book.themes),
  callout("សម្រាប់អ្នកណា", book.audience),
  heading("សៀវភៅផ្សេងទៀត"),
  ...ctx.related.map(product),
  ...sourceLinks(book),
  paragraph(book.closing),
  centeredButton(
    book.price ? `ទិញសៀវភៅ · ${book.price}` : "អាន PDF ឥតគិតថ្លៃ",
    book.price ? book.shop : GATE.pdf,
  ),
];
// Showcase: one full-width header card per format, each with a mockup.
const section = ({ title, description, image, cta, url, background, swapped, colors, ink = "#1d1b19" }) => ({
  ...header({ title, description, cta, url }),
  layout: "split",
  swapped,
  backgroundColor: background,
  textColor: ink,
  buttonColor: colors.button,
  buttonTextColor: "#ffffff",
  accentColor: colors.button,
  backgroundImageSrc: image?.src || "",
  backgroundImageWidth: image?.size[0] || null,
  backgroundImageHeight: image?.size[1] || null,
});
// Scene sets rotate by book, so pages built from the same look still differ.
const sceneSets = [
  { hero: "hero", audio: "phone", pdf: "tablet", paper: "stack", bundle: "bundle", pair: "book-phone" },
  { hero: "hero-float", audio: "phone-flat", pdf: "tablet-stand", paper: "flatlay", bundle: "book-tablet", pair: "duo" },
  { hero: "duo", audio: "phone", pdf: "tablet", paper: "flatlay", bundle: "bundle", pair: "book-tablet" },
  { hero: "hero-pages", audio: "phone-flat", pdf: "tablet-stand", paper: "stack", bundle: "book-phone", pair: "hero-float" },
];
const scenesFor = (ctx, shift = 0) => sceneSets[(ctx.index + shift) % sceneSets.length];
const showcasePage = (book, ctx) => {
  const colors = ctx.colors;
  const scene = scenesFor(ctx);
  const formats = [];
  if (audioOf(book))
    formats.push({
      title: "ស្ដាប់សៀវភៅជាសំឡេង",
      description: audioText(book).showcase,
      image: ctx.image(scene.audio),
      cta: "ស្ដាប់ឥឡូវនេះ",
      url: GATE.audio,
    });
  if (book.pdf) formats.push({
    title: "អាន PDF ឥតគិតថ្លៃ",
    description: "អាននៅលើទូរស័ព្ទ ថេប្លេត ឬកុំព្យូទ័រ។ គ្រាន់តែបញ្ចូលអ៊ីមែល ឬលេខទូរស័ព្ទ។",
    image: ctx.image(scene.pdf),
    cta: "ទាញយក PDF",
    url: GATE.pdf,
  });
  if (book.price)
    formats.push({
      title: "ទិញសៀវភៅក្រដាស",
      description: `សៀវភៅបោះពុម្ពភាសាខ្មែរ ${esc(book.price)} នៅហាងសៀវភៅ។ ល្អសម្រាប់អានជាមួយមិត្តភក្ដិ ឬក្រុមតូច។`,
      image: ctx.image(scene.paper),
      cta: `ទិញឥឡូវនេះ · ${book.price}`,
      url: book.shop,
    });
  return [
    {
      ...lookHeader({
        title: book.title,
        tagline: book.headline !== book.title && book.headline,
        summary: book.summary,
        author: book.author,
        pdf: book.price && book.pdf && GATE.pdf,
        cta: book.price ? `ទិញសៀវភៅ · ${book.price}` : "អាន PDF ឥតគិតថ្លៃ",
        url: book.price ? book.shop : GATE.pdf,
        image: "",
      }),
      ...(() => {
        const image = ctx.image(scene.hero);
        return {
          swapped: false,
          backgroundColor: colors.tint,
          textColor: "#1d1b19",
          buttonColor: colors.button,
          buttonTextColor: "#ffffff",
          accentColor: colors.button,
          backgroundImageSrc: image?.src || book.cover,
          backgroundImageWidth: image?.size[0] || 900,
          backgroundImageHeight: image?.size[1] || 900,
        };
      })(),
    },
    ...gatedCards(book),
    ...formats.map((format, index) =>
      section({
        ...format,
        background: index % 2 ? colors.tint : "#ffffff",
        swapped: index % 2 === 0,
        colors,
      }),
    ),
    heading(book.introHeading),
    paragraph(book.intro),
    heading("អ្វីដែលអ្នកនឹងស្វែងយល់"),
    numberedTopics(book.themes),
    callout("សម្រាប់អ្នកណា", book.audience),
    heading("សៀវភៅផ្សេងទៀត"),
    ...ctx.related.map(product),
    ...sourceLinks(book),
    {
      ...section({
        title: "ចាប់ផ្ដើមអានថ្ងៃនេះ",
        description: esc(book.closing),
        cta: book.price ? `ទិញសៀវភៅ · ${book.price}` : "អាន PDF ឥតគិតថ្លៃ",
        url: book.price ? book.shop : GATE.pdf,
        background: colors.tint,
        swapped: false,
        colors,
      }),
      layout: "wide",
    },
  ];
};
// Use the Showcase template for a translated wizard page while keeping the
// existing editorial defaults in the original builders.
export function localizedShowcasePage(book, ctx, copy, locale) {
  const colors = ctx.colors;
  const scene = scenesFor(ctx);
  const actions = [
    book.price && { title: copy.print, label: copy.buy, url: book.shop, image: ctx.image(scene.paper), description: esc(book.price) },
    book.pdf && { title: copy.readPdf, label: copy.download, url: GATE.pdf, item: book.pdf, image: ctx.image(scene.pdf) },
    book.audio && {
      title: copy.listenTo, label: copy.listen, url: GATE.audio, item: book.audio.url, image: ctx.image(scene.audio),
      description: esc(new Intl.DisplayNames(locale, {type:"language"}).of(book.audio.language)),
    },
  ].filter(Boolean);
  const main = actions[0];
  const primaryLabel = book.pdf && !book.price ? copy.readPdf : main.label;
  return [
    section({
      title: book.title,
      description: [book.headline !== book.title && `<strong>${esc(book.headline)}</strong>`, esc(book.summary), esc(book.author)].filter(Boolean).join("<br>"),
      image: ctx.image(scene.hero), cta: primaryLabel, url: main.url, background: colors.tint, swapped: false, colors,
    }),
    ...actions.map((action, index) => section({
      ...action, cta: action.label, background: index % 2 ? colors.tint : "#ffffff", swapped: index % 2 === 0, colors,
    })),
    heading(book.introHeading),
    paragraph(book.intro),
    heading(copy.topics),
    numberedTopics(book.themes),
    callout(copy.audience, book.audience),
    { ...section({
      title: copy.start, description: esc(book.closing), cta: primaryLabel, url: main.url,
      background: colors.tint, swapped: false, colors,
    }), layout: "wide" },
    ...actions.filter(action => action.item).map(action => ({
      ...cta({ title: action.title, text: "", cta: action.label, url: action.item, color: "#1d1b19", layout: "minimal" }),
      visibility: MEMBERS_ONLY,
    })),
  ];
}
// ---------- Mockup-led looks: Spotlight, Bento, Split ----------
// Format cards here are native call-to-action cards: a mockup image, a bold
// title line, one sentence and a button, all editable in the Ghost editor.
const cta = ({ title, text, cta: label, url, image, color, layout = "immersive", align = "left", background = "none" }) => ({
  type: "call-to-action",
  version: 1,
  layout,
  alignment: align,
  textValue: `<p><strong>${esc(title)}</strong></p><p>${esc(text)}</p>`,
  showButton: true,
  showDividers: false,
  buttonText: label,
  buttonUrl: url,
  buttonColor: color,
  buttonTextColor: "#ffffff",
  hasSponsorLabel: false,
  sponsorLabel: "",
  backgroundColor: background,
  linkColor: "text",
  imageUrl: image?.src || "",
  imageWidth: image?.size[0] || null,
  imageHeight: image?.size[1] || null,
});
const imageCard = (image, width = "wide", caption = "") => ({
  type: "image",
  version: 1,
  src: image?.src || "",
  width: image?.size[0] || null,
  height: image?.size[1] || null,
  title: "",
  alt: "",
  caption,
  cardWidth: width,
  href: "",
});
const formatCTAs = (book, scene, colors, layout, ctx) => [
  ...(book.price
    ? [cta({ title: `សៀវភៅក្រដាស · ${book.price}`, text: "សៀវភៅបោះពុម្ពភាសាខ្មែរ។", cta: "ទិញឥឡូវនេះ", url: book.shop, image: ctx.image(scene.paper), color: colors.button, layout })]
    : []),
  ...(book.pdf ? [cta({ title: "PDF ភាសាខ្មែរ · ឥតគិតថ្លៃ", text: "អាននៅលើទូរស័ព្ទ ថេប្លេត ឬកុំព្យូទ័រ។ គ្រាន់តែបញ្ចូលអ៊ីមែល ឬលេខទូរស័ព្ទ។", cta: "ទាញយក PDF", url: GATE.pdf, image: ctx.image(scene.pdf), color: colors.button, layout })] : []),
  ...(audioOf(book)
    ? [cta({ title: audioText(book).ctaTitle, text: audioText(book).ctaText, cta: "ស្ដាប់", url: GATE.audio, image: ctx.image(scene.audio), color: colors.button, layout })]
    : []),
];
const centeredHeader = ({ book, colors, background }) => ({
  ...lookHeader({
    title: book.title,
    tagline: book.headline !== book.title && book.headline,
    summary: book.summary,
    author: book.author,
    pdf: book.price && book.pdf && GATE.pdf,
    cta: book.price ? `ទិញសៀវភៅ · ${book.price}` : "អាន PDF ឥតគិតថ្លៃ",
    url: book.price ? book.shop : GATE.pdf,
    image: "",
  }),
  layout: "wide",
  alignment: "center",
  backgroundColor: background,
  buttonColor: colors.button,
  accentColor: colors.button,
});
const commonTail = (book, colors, ctx) => [
  heading(book.introHeading),
  paragraph(book.intro),
  heading("អ្វីដែលអ្នកនឹងស្វែងយល់"),
  numberedTopics(book.themes),
  callout("សម្រាប់អ្នកណា", book.audience),
  heading("សៀវភៅផ្សេងទៀត"),
  ...ctx.related.map(product),
  ...sourceLinks(book),
];
// Spotlight: centred launch page. Title first, then one big composite
// mockup, then the formats as three cards with their own mockups.
const spotlightPage = (book, ctx) => {
  const colors = ctx.colors, scene = scenesFor(ctx, 1);
  return [
    centeredHeader({ book, colors, background: colors.tint }),
    imageCard(ctx.image(scene.bundle), "wide"),
    heading("ជ្រើសរើសរបៀបអាន"),
    ...formatCTAs(book, scene, colors, "immersive", ctx),
    ...gatedCards(book),
    ...commonTail(book, colors, ctx),
    paragraph(book.closing),
    centeredButton(book.price ? `ទិញសៀវភៅ · ${book.price}` : "អាន PDF ឥតគិតថ្លៃ", book.price ? book.shop : GATE.pdf),
  ];
};
// Bento: a grid of tiles. The hero is a tinted split tile, the formats are
// tiles of different sizes, and a wide mockup tile closes the grid.
const bentoPage = (book, ctx) => {
  const colors = ctx.colors, scene = scenesFor(ctx, 2);
  const image = ctx.image(scene.hero);
  return [
    {
      ...centeredHeader({ book, colors, background: colors.tint }),
      layout: "split",
      alignment: "left",
      swapped: true,
      backgroundImageSrc: image?.src || book.cover || "",
      backgroundImageWidth: image?.size[0] || (book.cover ? 900 : null),
      backgroundImageHeight: image?.size[1] || (book.cover ? 900 : null),
    },
    ...formatCTAs(book, scene, colors, "immersive", ctx),
    ...gatedCards(book),
    imageCard(ctx.image(scene.pair), "wide", esc(book.closing)),
    ...commonTail(book, colors, ctx),
    {
      ...section({
        title: "ចាប់ផ្ដើមអានថ្ងៃនេះ",
        description: esc(book.summary),
        cta: book.price ? `ទិញសៀវភៅ · ${book.price}` : "អាន PDF ឥតគិតថ្លៃ",
        url: book.price ? book.shop : GATE.pdf,
        background: colors.tint,
        swapped: false,
        colors,
      }),
      layout: "wide",
    },
  ];
};
// Split: a large mockup stays in view on the left while the page scrolls on
// the right; formats are compact rows with small mockups.
const splitPage = (book, ctx) => {
  const colors = ctx.colors, scene = scenesFor(ctx, 3);
  return [
    imageCard(ctx.image(scene.hero), "full"),
    { ...centeredHeader({ book, colors, background: "#ffffff" }), alignment: "left" },
    heading("ជ្រើសរើសរបៀបអាន"),
    ...formatCTAs(book, scene, colors, "minimal", ctx),
    ...gatedCards(book),
    ...commonTail(book, colors, ctx),
    paragraph(book.closing),
    button(book.price ? `ទិញសៀវភៅ · ${book.price}` : "អាន PDF ឥតគិតថ្លៃ", book.price ? book.shop : GATE.pdf),
  ];
};

// The campaign looks keep optional formats in independent editable cards.
// Prefer the new poses, with older renders and the original cover as fallbacks.
const campaignAction = (book) =>
  book.price ? [`ទិញសៀវភៅ · ${book.price}`, book.shop] : ["អាន PDF ឥតគិតថ្លៃ", GATE.pdf];
const campaignHero = (book, ctx, scenes, { swapped, byline = false }) => {
  const image = ctx.image(...scenes);
  const { button, tint } = ctx.colors;
  const [label, url] = campaignAction(book);
  return {
    ...lookHeader({
      title: book.title,
      tagline: byline ? book.author : "",
      summary: book.summary,
      author: "",
      pdf: book.price && book.pdf && GATE.pdf,
      cta: label,
      url,
      image: "",
    }),
    swapped,
    backgroundColor: tint,
    textColor: "#292e37",
    buttonColor: button,
    accentColor: button,
    backgroundImageSrc: image?.src || book.cover || "",
    backgroundImageWidth: image?.size[0] || null,
    backgroundImageHeight: image?.size[1] || null,
  };
};
const campaignClosing = (book, colors) => {
  const [label, url] = campaignAction(book);
  return {
    ...section({
      title: book.title,
      description: [book.author, book.closing].filter(Boolean).map(esc).join("<br>"),
      cta: label,
      url,
      background: "#f9f9fb",
      swapped: false,
      colors,
    }),
    layout: "full",
  };
};
const campaignRelated = (book, ctx) => [
  ...(ctx.related.length ? [heading("សៀវភៅផ្សេងទៀត"), ...ctx.related.map(product)] : []),
  ...sourceLinks(book),
];
// Ghost stores the note in a native Markdown card beside the insertion point.
// Only the staff stylesheet displays it, and the public element has no text.
const editorNote = (message) => ({
  type: "markdown",
  version: 1,
  markdown: `<div hidden class="plp-editor-note" data-note="${esc(message)}"></div>`,
});
export const testimonialNote = () => editorNote(
  'OPTIONAL TESTIMONIALS. Replace this note with a Markdown card containing <div hidden data-lp-testimonials></div>. Below it add an optional heading, then a native Quote block per person. On a new line write — Full name, with an optional role on the next line. Add an approved Image card immediately before its quote for a portrait. Delete the note if you have no verified praise.',
);
export function withTestimonials(cards, enabled) {
  if (!enabled) return cards;
  // Put the editor note before questions, contact and closing content.
  const index = cards.findIndex((card) => card.type === "heading" && card.children[0]?.text === "សំណួរដែលគេសួរញឹកញាប់" ||
    card.type === "markdown" && card.markdown.includes("OPTIONAL FAQ"));
  const fallback = cards.findIndex((card) => card.visibility?.web?.nonMember === false);
  const insertion = index >= 0 ? index : fallback >= 0 ? fallback : cards.length;
  return [...cards.slice(0, insertion), testimonialNote(), ...cards.slice(insertion)];
}
const formatQuestions = (book) => [
  ...(book.pdf ? [toggle(
    "តើខ្ញុំអាចទាញយក PDF ដោយរបៀបណា?",
    "ចុចប៊ូតុង «ទាញយក PDF» រួចបញ្ចូលអ៊ីមែល ឬលេខទូរស័ព្ទ ដើម្បីទទួលបានតំណទាញយក។",
  )] : []),
  ...(audioOf(book) ? [toggle(
    "តើសៀវភៅជាសំឡេងមានជាភាសាអ្វី?",
    audioText(book).gated,
  )] : []),
  ...(book.price ? [toggle(
    "តើខ្ញុំអាចទិញសៀវភៅក្រដាសនៅឯណា?",
    "ចុចប៊ូតុង «ទិញឥឡូវនេះ» ដើម្បីមើលសៀវភៅនេះនៅហាងសៀវភៅ។",
  )] : []),
];
const campaignFAQ = (book) => {
  const questions = formatQuestions(book);
  return questions.length ? [heading("សំណួរដែលគេសួរញឹកញាប់"), ...questions] : [];
};
const campaignContact = () => editorNote("OPTIONAL CONTACT AND SIGNUP. Add a native Call to action with your real contact email or phone number, then a bulleted list of verified address, email and phone details. To invite readers to subscribe, use a native Signup card and select the appropriate newsletter, or link to the book's existing download form.");
const campaignBands = (book, ctx, pdfScenes = ["launch-tablet", "tablet"]) => [
  ...(audioOf(book) ? [{
    title: "ស្ដាប់ឥឡូវនេះ",
    description: audioText(book).showcase,
    image: ctx.image("phone-flat", "phone"),
    cta: "ស្ដាប់ឥឡូវនេះ",
    url: GATE.audio,
    background: "#ffffff",
    swapped: false,
  }] : []),
  ...(book.pdf ? [{
    title: "ទាញយកសៀវភៅអេឡិចត្រូនិកឥតគិតថ្លៃ",
    description: "អាននៅលើទូរស័ព្ទ ថេប្លេត ឬកុំព្យូទ័រ។ គ្រាន់តែបញ្ចូលអ៊ីមែល ឬលេខទូរស័ព្ទ។",
    image: ctx.image(...pdfScenes),
    cta: "ទាញយក PDF",
    url: GATE.pdf,
    background: "#f8f8fa",
    swapped: true,
  }] : []),
  ...(book.price ? [{
    title: "ទិញសៀវភៅក្រដាស",
    description: `សៀវភៅបោះពុម្ពភាសាខ្មែរ ${esc(book.price)} នៅហាងសៀវភៅ។`,
    image: ctx.image("launch-stack", "stack", "flatlay"),
    cta: `ទិញឥឡូវនេះ · ${book.price}`,
    url: book.shop,
    background: "#ffffff",
    swapped: false,
  }] : []),
];
const campaignBrief = (book) => [
  book.headline !== book.title && book.headline,
  book.intro,
  ...book.themes.map(([title, detail]) => [title, detail].filter(Boolean).join(" — ")),
  book.audience,
].filter(Boolean).map(esc).join("<br><br>");
const siblingCampaign = (book, ctx, author = false) => {
  const { colors } = ctx;
  // Keep untagged starter and legacy content as it was. For new pages the
  // book's scene index drives art independently of the saved treatment.
  const scene = ctx.variant && scenesFor(ctx);
  const tabletLead = !author && scene?.hero === "hero-float";
  const floatLead = scene?.hero === "hero-pages";
  const heroScenes = ["launch-book", "hero-float", author ? "hero-pages" : "hero"];
  if (tabletLead || floatLead) heroScenes.unshift(tabletLead ? "launch-tablet" : "hero-float");
  return [
    campaignHero(book, ctx, heroScenes, { swapped: false, byline: author }),
    ...campaignBands(book, ctx, tabletLead ? ["tablet-stand", "tablet"] : undefined).map((band) => section({ ...band, colors })),
    ...(author ? [section({
      title: book.author || book.introHeading,
      description: campaignBrief(book),
      background: "#ffffff",
      swapped: false,
      colors,
    })] : [
      heading(book.introHeading),
      paragraph(book.intro),
      { ...numberedTopics(book.themes), listType: "bullet", tag: "ul" },
      paragraph(book.audience),
    ]),
    editorNote("OPTIONAL FAQ. Edit the format questions below or add native Toggle cards. Remove the heading when removing all questions."),
    ...campaignFAQ(book),
    campaignContact(),
    ...campaignRelated(book, ctx),
    campaignClosing(book, colors),
    ...gatedCards(book),
  ];
};
const launchPage = (book, ctx) => siblingCampaign(book, ctx);
const authorPage = (book, ctx) => siblingCampaign(book, ctx, true);
const storybookPage = (book, ctx) => {
  const { colors } = ctx;
  const paired = ctx.variant && scenesFor(ctx)?.hero === "hero-pages";
  const hero = campaignHero(book, ctx, [...(paired ? ["story-pair"] : []), "story-book", "launch-book", "hero-float", "hero"], { swapped: true });
  const tablet = ctx.image("tablet-stand", "launch-tablet", "tablet");
  const spread = ctx.image("flatlay", "hero-pages");
  const distinct = (image, ...other) => other.includes(image?.src) ? null : image;
  return [
    hero,
    ...(book.pdf ? [section({
      ...campaignBands(book, ctx).find((band) => band.url === GATE.pdf),
      image: distinct(tablet, hero.backgroundImageSrc),
      description: "<strong>PDF</strong>" + "អានសៀវភៅនៅលើទូរស័ព្ទ ថេប្លេត ឬកុំព្យូទ័រ។",
      background: "#ffffff",
      swapped: false,
      colors,
    })] : []),
    editorNote("OPTIONAL ACTIVITIES. Add an illustrated Call to action card with approved activity art and a real resource link."),
    section({
      title: book.introHeading,
      description: `<strong>អំពីសៀវភៅ</strong>${campaignBrief(book)}`,
      image: distinct(spread, hero.backgroundImageSrc, book.pdf ? tablet?.src : null),
      background: "#ffffff",
      cta: book.price ? "ទិញសៀវភៅ" : "",
      url: book.price ? book.shop : "",
      swapped: false,
      colors,
    }),
    editorNote("OPTIONAL VIDEO. Add a heading and an illustrated Call to action with a YouTube video or playlist URL. For overlapping art, place a two-image Gallery immediately before the heading. An uploaded native Video card also works."),
    ...formats(book).filter((card) => card.productUrl === GATE.audio),
    ...campaignFAQ(book),
    campaignContact(),
    ...campaignRelated(book, ctx),
    { ...campaignClosing(book, colors), backgroundColor: "#ffffff" },
    ...gatedCards(book),
  ];
};

export const pageBuilders = {
  "custom-book-landing-tactile": lookPage,
  "custom-book-landing-editorial": lookPage,
  "custom-book-landing-night": lookPage,
  "custom-book-landing-showcase": showcasePage,
  "custom-book-landing-spotlight": spotlightPage,
  "custom-book-landing-bento": bentoPage,
  "custom-book-landing-split": splitPage,
  "custom-book-landing-launch": launchPage,
  "custom-book-landing-author": authorPage,
  "custom-book-landing-storybook": storybookPage,
};
export {
  sourceLinks,
  shop,
  GATE,
  MEMBERS_ONLY,
  gatedCards,
  lookHeader,
  formats,
  section,
  sceneSets,
  scenesFor,
  cta,
  imageCard,
  centeredHeader,
  lookPage,
  showcasePage,
  spotlightPage,
  bentoPage,
  splitPage,
};
