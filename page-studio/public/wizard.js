/* New book page wizard. Opens over Ghost Admin and walks staff through a
   complete book landing page: details, cover and mockups, formats, words
   (with an optional AI draft), look, address, then preview and publish.
   Pages are built from native Ghost cards by book-pages.mjs, the same
   builder as the tested looks, so they stay editable in Ghost's editor. */
(() => {
  "use strict";
  if (window.gatheredTypeNewBook) return;
  const installed = null;
  const landingDomain = installed?.landingDomain || globalThis.marketingBrand?.landingDomain || "publication.example";
  const landingBase = installed ? "" : globalThis.marketingBrand?.landingBase;
  const landingURL = (slug) => landingBase ? `${landingBase}/${slug}/` : `https://${slug}.${landingDomain}/`;
  const prefix = "/ghost/gathered-type/landing/";
  const STORE = "gathered-type-new-book-v1";
  const headers = { "Accept-Version": "v6.0", "X-Requested-With": "XMLHttpRequest" };
  for (const href of [prefix + "wizard.css", "/assets/fonts/khmer/khmer-fonts.css"]) {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = href;
    document.head.append(link);
  }

  // ---------- Small helpers ----------
  const h = (tag, props = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
      if (value === undefined || value === null || value === false) continue;
      if (key === "class") node.className = value;
      else if (key === "text") node.textContent = value;
      else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
      else if (key in node && typeof value !== "string") node[key] = value;
      else node.setAttribute(key, value === true ? "" : value);
    }
    node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
    return node;
  };
  const svg = (paths, size = 24) => {
    const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    s.setAttribute("viewBox", `0 0 ${size} ${size}`);
    s.setAttribute("fill", "none");
    s.setAttribute("stroke", "currentColor");
    s.setAttribute("stroke-width", "1.8");
    s.setAttribute("stroke-linecap", "round");
    s.setAttribute("stroke-linejoin", "round");
    s.setAttribute("aria-hidden", "true");
    s.innerHTML = paths;
    return s;
  };
  const icon = {
    check: () => svg('<path d="M5 12.5l4.5 4.5L19 7.5"/>'),
    upload: () => svg('<path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/>'),
    book: () => svg('<path d="M4 5a2 2 0 0 1 2-2h13v15H6a2 2 0 0 0-2 2z"/><path d="M4 20a2 2 0 0 0 2 1h13v-3"/>'),
    info: () => svg('<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>'),
    alert: () => svg('<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17h.01"/>'),
    spark: () => svg('<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>'),
    external: () => svg('<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>'),
  };
  async function api(path, options = {}) {
    const response = await fetch(path, {
      credentials: "same-origin",
      cache: "no-store",
      ...options,
      headers: { ...headers, "Content-Type": "application/json", ...options.headers },
    });
    let data = {};
    try {
      data = await response.json();
    } catch {}
    if (!response.ok) {
      const problem = new Error(data.errors?.[0]?.message || data.error || "The server could not be reached. Check your connection and try again.");
      problem.status = response.status;
      throw problem;
    }
    return data;
  }
  // Uploads go straight to Ghost under the staff member's own session.
  async function upload(kind, blob, name) {
    const form = new FormData();
    form.append("file", blob, name);
    if (kind === "images") form.append("purpose", "image");
    const response = await fetch(`/ghost/api/admin/${kind}/upload/`, {
      method: "POST",
      credentials: "same-origin",
      headers,
      body: form,
    });
    let data = {};
    try {
      data = await response.json();
    } catch {}
    if (!response.ok) throw new Error(data.errors?.[0]?.message || "The upload did not finish. Check your connection and try again.");
    return (data.images || data.files || data.media)[0].url;
  }
  const readAsDataURL = (blob) =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error("The file could not be read."));
      reader.readAsDataURL(blob);
    });
  const imageSize = (src) =>
    new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve([img.naturalWidth, img.naturalHeight]);
      img.onerror = () => reject(new Error("This file is not an image we can read. Use a JPG, PNG or WebP file."));
      img.src = src;
    });
  const slugify = (text) =>
    String(text || "")
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9\s-]/g, "")
      .trim()
      .replace(/[\s-]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 50)
      .replace(/-$/, "");
  // Pasted links must be https; files uploaded to this Ghost use its own address.
  const isURL = (value) => {
    const v = String(value || "").trim();
    return /^https:\/\/[^\s/$.?#].[^\s]*$/i.test(v) || v.startsWith(location.origin + "/");
  };
  const hasKhmer = (text) => /[ក-៿]/.test(text || "");
  // Accessible palette from a chosen accent (same rules as the renderer).
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const toHex = (c) => "#" + c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("");
  const lum = (c) => {
    const [r, g, b] = c.map((v) => {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a, b) => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  };
  const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
  function paletteFor(hex) {
    const accent = rgb(hex);
    let button = accent;
    while (contrast(button, [255, 255, 255]) < 4.6) button = mix(button, [0, 0, 0], 0.06);
    return { accent: hex, button: toHex(button), tint: toHex(mix(accent, [255, 255, 255], 0.9)), deep: toHex(mix(accent, [10, 10, 12], 0.78)) };
  }

  // ---------- State (saved in this browser as staff work) ----------
  const blank = () => ({
    version: 1,
    step: 0,
    reached: 0,
    book: { title: "", englishTitle: "", author: "", about: "", audienceNote: "" },
    cover: null,
    spine: null,
    physical: { binding: "paperback", pageCount: null },
    shopBook: null,
    mockups: { status: "idle", images: {}, message: "", done: 0, total: 0 },
    colors: null,
    formats: {
      paperback: { on: true, price: "", shop: "" },
      pdf: { on: true, url: "", name: "" },
      audio: { on: false, url: "", name: "", language: installed?.locale || "en" },
    },
    words: { tagline: "", summary: "", introHeading: "", intro: "", themes: [["", ""], ["", ""], ["", ""]], audience: "", closing: "" },
    aiUsed: false,
    look: "custom-book-landing-showcase",
    variant: "",
    slug: "",
    slugEdited: false,
    page: null,
    reviewed: false,
  });
  let state = load();
  function load() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORE) || "null");
      if (saved?.version === 1) {
        // A render or upload cannot survive a reload; offer to run it again.
        if (["rendering", "uploading"].includes(saved.mockups?.status))
          saved.mockups = { status: "failed", images: {}, message: "Making the mockups was interrupted. Make them again." };
        return { ...blank(), ...saved };
      }
    } catch {}
    return blank();
  }
  let saveTimer = null,
    savedAt = null;
  function saveProgress() {
    clearTimeout(saveTimer);
    if (state.page?.status === "published") return true;
    try {
      localStorage.setItem(STORE, JSON.stringify(state));
      savedAt = new Date();
      if (ui.saved) { if (ui.saved.textContent !== "Progress saved in this browser") ui.saved.textContent = "Progress saved in this browser"; ui.saved.dataset.error = "false"; }
      return true;
    } catch {
      if (ui.saved) { if (ui.saved.dataset.error !== "true") ui.saved.textContent = "Progress not saved. Keep this window open until you save a draft."; ui.saved.dataset.error = "true"; }
      return false;
    }
  }
  function persist() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveProgress, 300);
  }
  const closeWizard = () => {
    if (saveProgress() || window.confirm("Your latest changes are not saved. Close and lose these changes?")) ui.dialog.close();
  };

  // ---------- Shell ----------
  const ui = {};
  const showcase = "custom-book-landing-showcase";
  let language = installed?.locale || "en", languagePacks = {}, bookCopy;
  let bookLanguageReady;
  const localizedBook = () => language.split("-")[0] !== "km";
  const bookLook = () => localizedBook() ? showcase : state.look;
  const audioLanguageName = code => languagePacks[code]?.name || (code === "km" ? "Khmer" : "English");
  const readerPrice = amount => localizedBook()
    ? new Intl.NumberFormat(language, {style:"currency",currency:"USD"}).format(Number(amount))
    : `$${Number(amount).toFixed(2)}`;
  async function loadBookLanguage() {
    const options = {signal:AbortSignal.timeout(5000)};
    const settings = await api("/ghost/api/admin/site/", options).catch(() => ({}));
    const configured = settings.site?.locale;
    if (configured?.split("-")[0] === "km") {
      language = configured;
      languagePacks = {};
      bookCopy = undefined;
      return;
    }
    language = configured || "en";
    languagePacks = await api("/_gathered-type/form-languages.json", {signal:AbortSignal.timeout(5000)}).catch(() => ({}));
    const pack = languagePacks[language] || languagePacks[language.split("-")[0]] || languagePacks.en;
    bookCopy = pack?.book;
    if (!state.formats.audio.on) state.formats.audio.language = Object.hasOwn(languagePacks, language) ? language :
      Object.hasOwn(languagePacks, language.split("-")[0]) ? language.split("-")[0] : "en";
  }
  let status = { mockups: false, ai: false },
    library = [];
  const steps = [
    { id: "book", label: "Book", render: stepBook, check: checkBook },
    { id: "cover", label: "Cover", render: stepCover, check: checkCover },
    { id: "formats", label: "Formats", render: stepFormats, check: checkFormats },
    { id: "words", label: "Words", render: stepWords, check: checkWords },
    { id: "look", label: "Look", render: stepLook, check: () => null },
    { id: "address", label: "Address", render: stepAddress, check: checkAddress },
    { id: "publish", label: "Publish", render: stepPublish, check: () => null },
  ];

  async function open() {
    if (!ui.dialog) build();
    ui.dialog.showModal();
    // Start on the step heading, not the Close button.
    // Resolve the publication language before creating or updating a draft.
    if (installed) {
      show(state.step, true);
    } else {
      bookLanguageReady = loadBookLanguage();
      if (steps[state.step].id !== "publish") show(state.step, true);
      ui.next.disabled = true;
    }
    try {
      [status, library] = await Promise.all([
        api(prefix + "wizard/status"),
        api(prefix + "library.json").then((d) => d.books || []),
      ]);
    } catch (problem) {
      if (problem.status === 401 || problem.status === 403) {
        setStatus("Sign in as staff to use the wizard.");
        return;
      }
    }
    if (installed) {
      if (["book", "words", "cover"].includes(steps[state.step].id)) show(state.step, false);
    } else {
      await bookLanguageReady;
      if (!ui.dialog.open) return;
      ui.next.disabled = false;
      show(state.step, false);
    }
  }
  function build() {
    ui.dialog = h("dialog", { class: "nbw", "aria-labelledby": "nbw-heading" });
    ui.steps = h("ol", { class: "nbw-steps", "aria-label": "Steps" });
    ui.saved = h("span", { class: "nbw-saved", "aria-live": "polite" });
    const close = h("button", { class: "nbw-btn nbw-btn-quiet", type: "button", text: "Close", onclick: closeWizard });
    ui.dialog.append(
      h("header", { class: "nbw-top" },
        h("h1", { id: "nbw-heading", text: "New book page" }),
        ui.steps,
        h("div", { class: "nbw-top-actions" }, ui.saved, close),
      ),
    );
    ui.main = h("main", { class: "nbw-main" });
    ui.aside = h("aside", { class: "nbw-aside", "aria-label": "Live preview" });
    ui.body = h("div", { class: "nbw-body" }, ui.main, ui.aside);
    ui.back = h("button", { class: "nbw-btn", type: "button", text: "Back", onclick: () => show(state.step - 1) });
    ui.next = h("button", { class: "nbw-btn nbw-btn-primary", type: "button", text: "Continue", onclick: next });
    ui.status = h("p", { class: "nbw-foot-status", role: "status", "aria-live": "polite" });
    ui.previewToggle = h("button", {
      class: "nbw-btn nbw-btn-quiet nbw-preview-toggle",
      type: "button",
      text: "Preview",
      onclick: () => {
        const on = ui.body.toggleAttribute("data-preview");
        ui.previewToggle.textContent = on ? "Back to editing" : "Preview";
        if (on) renderPreview();
      },
    });
    ui.foot = h("footer", { class: "nbw-foot" }, ui.back, ui.status, h("div", { class: "nbw-top-actions" }, ui.previewToggle, ui.next));
    ui.dialog.append(ui.body, ui.foot);
    ui.dialog.addEventListener("cancel", e => { e.preventDefault(); closeWizard(); });
    ui.dialog.addEventListener("close", saveProgress);
    window.addEventListener("beforeunload", e => {
      if (ui.dialog.open && !saveProgress()) { e.preventDefault(); e.returnValue = ""; }
    });
    document.body.append(ui.dialog);
  }
  function setStatus(text, kind = "error") {
    ui.status.textContent = text || "";
    ui.status.dataset.kind = kind;
  }
  function renderSteps() {
    ui.steps.replaceChildren(
      ...steps.map((step, index) =>
        h("li", { "aria-current": index === state.step ? "step" : null, "data-done": index < state.reached && index !== state.step ? true : null },
          h("button", {
            type: "button",
            disabled: index > state.reached,
            onclick: () => show(index),
            "aria-label": `Step ${index + 1}: ${step.label}`,
          }, h("span", { text: step.label })),
        ),
      ),
    );
  }
  function show(index, focus = true) {
    index = Math.max(0, Math.min(steps.length - 1, index));
    state.step = index;
    state.reached = Math.max(state.reached, index);
    persist();
    setStatus("");
    ui.body.removeAttribute("data-preview");
    ui.previewToggle.textContent = "Preview";
    renderSteps();
    const content = steps[index].render();
    ui.main.replaceChildren(content);
    ui.main.scrollTop = 0;
    ui.back.hidden = index === 0;
    ui.next.hidden = steps[index].id === "publish";
    ui.next.textContent = index === steps.length - 2 ? "Save and preview" : "Continue";
    ui.aside.hidden = steps[index].id === "publish";
    renderPreview();
    if (focus) content.querySelector("h2")?.focus();
  }
  function next() {
    const problem = steps[state.step].check();
    if (problem) {
      setStatus(problem.message);
      const field = problem.field && ui.main.querySelector(`#nbw-${problem.field}`);
      if (field) {
        field.setAttribute("aria-invalid", "true");
        field.focus();
        field.scrollIntoView({ block: "center", behavior: "smooth" });
      }
      return;
    }
    show(state.step + 1);
  }
  function stepShell(title, lead, ...children) {
    return h("section", { class: "nbw-step" }, h("h2", { tabindex: "-1", text: title }), lead ? h("p", { class: "nbw-lead", text: lead }) : null, ...children);
  }
  function field({ id, label, value, onInput, hint, example, optional, km, multiline, max, rows, type = "text", placeholder, inputMode }) {
    const error = h("p", { class: "nbw-error", id: `nbw-${id}-error` });
    const control = h(multiline ? "textarea" : "input", {
      id: `nbw-${id}`,
      type: multiline ? null : type,
      lang: km ? language : null,
      dir: km && localizedBook() ? "auto" : null,
      rows: rows || null,
      placeholder,
      inputmode: inputMode,
      "aria-describedby": [hint && `nbw-${id}-hint`, `nbw-${id}-error`].filter(Boolean).join(" "),
      autocomplete: "off",
    });
    control.value = value || "";
    const count = max ? h("span", { class: "nbw-count", "aria-hidden": "true" }) : null;
    const update = () => {
      if (!count) return;
      const n = [...control.value].length;
      count.textContent = `${n} / ${max}`;
      count.toggleAttribute("data-over", n > max);
    };
    control.addEventListener("input", () => {
      control.removeAttribute("aria-invalid");
      error.textContent = "";
      onInput(control.value);
      update();
      persist();
      schedulePreview();
    });
    update();
    return h("div", { class: "nbw-field" },
      h("label", { for: `nbw-${id}` }, label, optional ? h("span", { class: "nbw-optional", text: " (optional)" }) : null),
      hint ? h("p", { class: "nbw-hint", id: `nbw-${id}-hint`, text: hint }) : null,
      control,
      count,
      example && !localizedBook() ? h("p", { class: "nbw-example" }, "Example: ", h("span", { lang: "km", class: "nbw-km", text: example })) : null,
      error,
    );
  }
  const note = (text, warn = false) => h("div", { class: `nbw-note${warn ? " nbw-note-warn" : ""}` }, warn ? icon.alert() : icon.info(), h("p", {}, ...[].concat(text)));
  const example = (key) => library[0]?.[key] || "";

  // ---------- 1. Book ----------
  function stepBook() {
    const b = state.book;
    return stepShell(
      "Tell us about the book",
      "Start with the basics. You can change anything later, here or in the page editor.",
      shopBookPicker(),
      field({ id: "title", label: localizedBook() ? "Book title" : "Book title in Khmer", value: b.title, km: true, onInput: (v) => (b.title = v), example: example("title"), max: 70 }),
      h("div", { class: "nbw-row" },
        field({ id: "englishTitle", label: "English title", optional: true, value: b.englishTitle, onInput: (v) => (b.englishTitle = v), hint: localizedBook() ? "Used as a starting point for the page address." : "Used for the web address and the AI draft." }),
        field({ id: "author", label: "Author", value: b.author, onInput: (v) => (b.author = v), hint: "As it should appear on the page." }),
      ),
      field({
        id: "about",
        label: "What is the book about?",
        multiline: true,
        rows: 5,
        value: b.about,
        onInput: (v) => (b.about = v),
        hint: localizedBook() ? "Add a few sentences in your own words." : "A few sentences in your own words, in English or Khmer. The AI only uses facts you write here, so include the main ideas.",
        placeholder: "For example: A guide to starting a small garden, with practical advice for choosing plants and caring for them.",
      }),
      field({ id: "audienceNote", label: "Who is it for?", optional: true, value: b.audienceNote, onInput: (v) => (b.audienceNote = v), hint: "For example: beginners, students, or book groups." }),
    );
  }
  function shopBookPicker() {
    const slot = h("div");
    if (!status.shop) return slot;
    import(prefix + "shop-picker.mjs").then(({shopPicker}) => {
      if (!slot.isConnected) return;
      slot.append(shopPicker({h, api, prefix, selected:state.shopBook, onChoose: book => {
        if ((state.cover || state.page || state.book.title) && !window.confirm("Use this shop book? This replaces the current wizard details and images. Any existing Ghost draft stays saved separately.")) return;
        ++mockupJob;
        state = blank();
        state.shopBook = book;
        state.book = {...state.book, title:book.title?.km || "", englishTitle:book.title?.en || "", author:book.author || "",
          about:book.description?.km || book.description?.en || ""};
        state.physical.pageCount = book.pages || null;
        state.cover = null; state.spine = null; state.colors = null;
        state.mockups = {status:"idle", images:{}, message:""};
        state.formats.paperback.shop = book.shop || "";
        persist(); show(state.step, false);
        setStatus("Book details imported. Check them below, then choose the flat front cover in the next step.", "info");
      }}));
    }).catch(() => slot.append(note("The shop picker could not load. Enter the details below.", true)));
    return slot;
  }
  function invalidateMockups() {
    ++mockupJob;
    state.mockups = {status:"idle", images:{}, message:""};
    persist(); refreshMockups();
  }
  function physicalFields() {
    const binding = h("select", {id:"nbw-binding"},
      ...[["paperback","Paperback"],["hardcover","Hardcover"],["cloth","Cloth-bound hardcover"],["booklet","Stapled booklet"],["magazine","Magazine"]].map(([value,text]) => h("option", {value,text})));
    binding.value = state.physical.binding;
    binding.addEventListener("change", () => { state.physical.binding = binding.value; invalidateMockups(); });
    const pages = h("input", {id:"nbw-pageCount", type:"number", min:1, max:10000, step:1, value:state.physical.pageCount ?? "", placeholder:"e.g. 160"});
    pages.addEventListener("input", () => {
      const value = pages.value === "" ? null : Number(pages.value);
      pages.setCustomValidity(value !== null && (!Number.isInteger(value) || value < 1 || value > 10000) ? "Enter 1–10,000 pages, or leave blank." : "");
      if (!pages.checkValidity()) { pages.reportValidity(); return; }
      state.physical.pageCount = value; invalidateMockups();
    });
    return h("div", {}, h("div", {class:"nbw-row"},
      h("div", {class:"nbw-field"}, h("label", {for:binding.id,text:"Binding"}), binding),
      h("div", {class:"nbw-field"}, h("label", {for:pages.id,text:"Number of pages (optional)"}), pages)),
      h("p", {class:"nbw-hint",text:"More pages make a thicker book. Thickness is estimated from typical paper; spine artwork sets the thickness when supplied. Confirm the binding for shop books."}));
  }
  function shopCoverGallery() {
    if (!state.shopBook?.images?.length) return null;
    const gallery = h("div", {class:"nbw-shop-gallery"});
    for (const image of state.shopBook.images) {
      const src = `${prefix}shop-books?id=${encodeURIComponent(state.shopBook.id)}&image=${image.index}`;
      const button = h("button", {class:"nbw-shop-cover", type:"button", 'aria-label':`Use shop image ${image.index+1} as the flat front cover`,
        onclick: async () => {
          button.disabled = true;
          const bookState = state;
          try {
            const response = await fetch(src, {credentials:"same-origin"});
            if (!response.ok) throw Error("This shop image could not be loaded. Try another image or upload a cover.");
            const blob = await response.blob();
            if (state !== bookState) return;
            await coverChosen(new File([blob], "shop-cover.jpg", {type:"image/jpeg"}), ui.main.querySelector(".nbw-drop-thumb"));
          } catch(error) { setStatus(error.message); }
          finally { button.disabled = false; }
        }}, h("img", {src,alt:"",loading:"lazy"}), h("span",{text:`Image ${image.index+1}`}));
      gallery.append(button);
    }
    return h("div", {}, h("h3", {text:"Shop image gallery"}),
      h("p", {class:"nbw-hint",text:"Choose the flat front cover, not an existing 3D shop photo. If it is missing, upload the original below."}), gallery);
  }
  function checkBook() {
    const b = state.book;
    if (!b.title.trim()) return { field: "title", message: localizedBook() ? "Add the book title." : "Add the book's title in Khmer." };
    if (!localizedBook() && !hasKhmer(b.title)) return { field: "title", message: "The title should be in Khmer script. Put the English title in the next box." };
    if (!b.author.trim()) return { field: "author", message: "Add the author's name." };
    return null;
  }

  // ---------- 2. Cover and mockups ----------
  let mockupJob = 0, coverJob = 0;
  function stepCover() {
    const input = h("input", { class: "nbw-file", type: "file", accept: "image/jpeg,image/png,image/webp", id: "nbw-cover", "aria-describedby": "nbw-cover-help" });
    const thumb = h("div", { class: "nbw-drop-thumb" }, state.cover ? h("img", { src: state.cover.src, alt: "Your cover" }) : icon.book());
    const choose = h("button", { class: "nbw-btn", type: "button", onclick: () => input.click() }, icon.upload(), state.cover ? "Choose a different file" : "Choose the cover file");
    const drop = h("div", { class: "nbw-drop" },
      thumb,
      h("div", {},
        h("strong", { text: state.cover ? "Front cover added" : "Add the front cover" }),
        h("p", { id: "nbw-cover-help", text: "The flat front cover as printed (not a photo, not the back). JPG, PNG or WebP, at least 1500px tall is best." }),
        choose,
      ),
      input,
    );
    const take = (file) => file && coverChosen(file, thumb);
    input.addEventListener("change", () => take(input.files[0]));
    for (const type of ["dragenter", "dragover"])
      drop.addEventListener(type, (e) => {
        e.preventDefault();
        drop.dataset.over = "";
      });
    for (const type of ["dragleave", "drop"]) drop.addEventListener(type, () => delete drop.dataset.over);
    drop.addEventListener("drop", (e) => {
      e.preventDefault();
      take(e.dataTransfer.files[0]);
    });
    const spineInput = h("input", { type: "file", accept: "image/jpeg,image/png,image/webp", id: "nbw-spine" });
    spineInput.addEventListener("change", async () => {
      const file = spineInput.files[0];
      if (!file) return;
      try {
        setStatus("Uploading the spine…", "info");
        const bookState = state;
        const src = await upload("images", file, `${fileBase()}-spine.${file.name.split(".").pop()}`);
        if (state !== bookState) return;
        state.spine = {src};
        invalidateMockups();
        setStatus("Spine added. Make the mockups again to use it.", "info");
      } catch (problem) {
        setStatus(problem.message);
      }
    });
    return stepShell(
      "Add the cover",
      "We turn your cover into 3D mockups: a standing book, a tablet, a phone and a stack of books. It takes about half a minute, and you can carry on while it works.",
      physicalFields(),
      shopCoverGallery(),
      drop,
      mockupPanel(),
      h("details", {},
        h("summary", { text: "Have the spine artwork too? (optional)" }),
        h("p", { class: "nbw-hint", text: "With the printed spine, the 3D book shows the real spine and thickness. Without it, the spine uses the cover colour and the title." }),
        h("div", { class: "nbw-field" }, h("label", { for: "nbw-spine", text: "Spine image (tall, top of the spine at the top)" }), spineInput),
        state.spine ? h("p", { class: "nbw-uploaded" }, icon.check(), "Spine added") : null,
      ),
    );
  }
  async function coverChosen(file, thumb) {
    const selection = ++coverJob, bookState = state;
    setStatus("");
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return setStatus("Use a JPG, PNG or WebP image for the cover.");
    if (file.size > 15 * 1024 * 1024) return setStatus("That file is over 15 MB. Export the cover a little smaller and try again.");
    try {
      const data = await readAsDataURL(file);
      const [w, hgt] = await imageSize(data);
      if (w > hgt * 1.05) return setStatus("This image is wider than it is tall. Upload the front cover only, not a spread or a photo.");
      if (hgt < 800) return setStatus(`This cover is only ${hgt}px tall, so the mockups would look blurry. Upload a larger file (1500px tall or more is best).`);
      if (selection !== coverJob || state !== bookState) return;
      invalidateMockups();
      thumb?.replaceChildren(h("img", { src: data, alt: "Your cover" }));
      setStatus("Uploading the cover…", "info");
      const src = await upload("images", file, `${fileBase()}-cover.${file.name.split(".").pop()}`);
      if (selection !== coverJob || state !== bookState) return;
      state.cover = { src, size: [w, hgt] };
      state.colors = null;
      persist();
      setStatus("");
      makeMockups(data);
      if (steps[state.step].id === "cover") show(state.step, false);
    } catch (problem) {
      setStatus(problem.message);
    }
  }
  const fileBase = () => slugify(state.book.englishTitle) || slugify(state.slug) || "book";
  async function makeMockups(coverData) {
    const job = ++mockupJob;
    state.mockups = { status: "rendering", images: {}, message: "", done: 0, total: 0 };
    refreshMockups();
    if (!status.mockups) {
      state.mockups = { status: "failed", images: {}, message: "Mockups are not available right now, so the page will use the flat cover. You can continue." };
      return refreshMockups();
    }
    try {
      const fetchData = async (src) => readAsDataURL(await (await fetch(src, { credentials: "same-origin" })).blob());
      const cover = coverData || (await fetchData(state.cover.src));
      const spine = state.spine ? await fetchData(state.spine.src) : null;
      const { createBookMedia } = await import(prefix + "book-media.mjs");
      const result = await createBookMedia({
        request: (data) => api(prefix + "mockups", { method: "POST", body: JSON.stringify(data) }),
        upload: (blob, name) => upload("images", blob, name),
        cover, spine, title: state.book.title, author: state.book.author.split(" · ")[0],
        audio: state.formats.audio.on ? state.formats.audio.language : null,
        binding:state.physical.binding, pageCount:state.physical.pageCount,
        paperback: state.formats.paperback.on, fileBase: fileBase(),
        current: () => job === mockupJob,
        progress: (update) => {
          if (job !== mockupJob) return;
          if (!state.colors?.custom) state.colors = { ...update.palette };
          const { palette, ...mockups } = update;
          state.mockups = { ...mockups, message: "" };
          refreshMockups();
        },
      });
      if (!result || job !== mockupJob) return;
      state.mockups.status = "done";
    } catch (problem) {
      if (job !== mockupJob) return;
      state.mockups = { status: "failed", images: {}, message: `${problem.message} The page can use the flat cover instead.` };
    }
    persist();
    refreshMockups();
  }
  function refreshMockups() {
    persist();
    const panel = ui.main?.querySelector("[data-mockups]");
    if (panel) panel.replaceWith(mockupPanel());
    renderPreview();
  }
  function mockupPanel() {
    const m = state.mockups;
    const wrap = h("div", { "data-mockups": "" });
    if (!state.cover) return wrap;
    const show = ["hero", "tablet", "phone", "stack"].map((name) => m.images[name] || (name === "stack" ? m.images.flatlay : null));
    const busy = ["rendering", "uploading"].includes(m.status);
    wrap.append(
      h("div", { class: "nbw-progress", hidden: !busy },
        h("span", { class: "nbw-spinner", "aria-hidden": "true" }),
        h("span", { role: "status", text: m.status === "uploading" ? `Saving the mockups (${m.done} of ${m.total})…` : "Making your mockups… about half a minute. You can continue to the next step." }),
      ),
    );
    const grid = h("div", { class: "nbw-mockups", style: state.colors ? `--tint:${state.colors.tint}` : null, "data-revealed": m.status === "done" ? true : null });
    show.forEach((img, i) =>
      grid.append(h("div", { class: "nbw-mockup", style: `--i:${i}`, "data-loading": busy && !img ? true : null }, img ? h("img", { src: img.src, alt: "" }) : null)),
    );
    if (busy || m.status === "done") wrap.append(grid);
    if (m.status === "done") wrap.append(h("p", { class: "nbw-hint", style: "margin-top:10px", text: `${Object.keys(m.images).length} mockups ready. Different looks use different ones.` }));
    if (m.status === "failed")
      wrap.append(note([m.message, " ", h("button", { class: "nbw-link", type: "button", text: "Make the mockups again", onclick: () => makeMockups() })], true));
    if (m.status === "idle" && state.cover)
      wrap.append(h("p", { class: "nbw-progress" }, h("button", { class: "nbw-btn", type: "button", text: "Make the mockups", onclick: () => makeMockups() })));
    if (state.colors) {
      const picker = h("input", { type: "color", value: state.colors.accent, "aria-label": "Book colour" });
      picker.addEventListener("input", () => {
        state.colors = { ...paletteFor(picker.value), authorDark: state.colors.authorDark, custom: true };
        refreshMockups();
      });
      wrap.append(
        h("div", { class: "nbw-colour" },
          h("div", { class: "nbw-swatch", "aria-hidden": "true" }, h("span", { style: `background:${state.colors.tint}` }), h("span", { style: `background:${state.colors.button}` })),
          h("div", {}, h("strong", { text: "Book colour" }), h("p", { class: "nbw-hint", text: "Picked from your cover. Buttons stay dark enough to read." })),
          picker,
        ),
      );
    }
    return wrap;
  }
  function checkCover() {
    if (ui.main.querySelector("#nbw-pageCount")?.validity.valid === false) return {field:"pageCount",message:"Enter 1–10,000 pages, or leave blank."};
    if (!state.cover) return { field: "cover", message: "Add the front cover to continue." };
    return null;
  }

  // ---------- 3. Formats ----------
  function stepFormats() {
    const f = state.formats;
    const choice = (key, title, text, body) => {
      const box = h("input", { type: "checkbox", checked: f[key].on, id: `nbw-${key}-on` });
      const wrap = h("div", { class: "nbw-choice", "data-on": f[key].on ? true : null },
        h("label", { for: `nbw-${key}-on` }, box, h("strong", { text: title }), h("span", { text })),
        f[key].on ? h("div", { class: "nbw-choice-body" }, body()) : null,
      );
      box.addEventListener("change", () => {
        f[key].on = box.checked;
        persist();
        show(state.step, false);
      });
      return wrap;
    };
    const fileOrLink = (key, kind, accept, label, max) => {
      const input = h("input", { type: "file", accept, id: `nbw-${key}-file` });
      const done = f[key].url ? h("p", { class: "nbw-uploaded" }, icon.check(), f[key].name || f[key].url) : null;
      input.addEventListener("change", async () => {
        const file = input.files[0];
        if (!file) return;
        if (file.size > max * 1024 * 1024) return setStatus(`That file is over ${max} MB. Ask the designer for a smaller export.`);
        try {
          setStatus(`Uploading ${file.name}… large files can take a minute.`, "info");
          f[key].url = await upload(kind, file, file.name);
          f[key].name = file.name;
          persist();
          setStatus("");
          show(state.step, false);
        } catch (problem) {
          setStatus(problem.message);
        }
      });
      return [
        h("div", { class: "nbw-field" }, h("label", { for: `nbw-${key}-file`, text: label }), input),
        done,
        h("p", { class: "nbw-or", text: "or paste a link" }),
        field({ id: `${key}-url`, label: "Link", value: f[key].name ? "" : f[key].url, type: "url", placeholder: "https://…", onInput: (v) => ((f[key].url = v.trim()), (f[key].name = "")) }),
      ];
    };
    return stepShell(
      "How can people get the book?",
      "Choose every format you have. Each gets its own button on the page.",
      choice("paperback", "Printed book", "Available from your shop", () => [
        h("div", { class: "nbw-row" },
          field({ id: "price", label: "Price (US dollars)", value: f.paperback.price, type: "text", inputMode: "decimal", placeholder: "3.00", onInput: (v) => (f.paperback.price = v) }),
          h("div"),
        ),
        field({ id: "shop", label: "Shop link", type: "url", value: f.paperback.shop, placeholder: installed?.shop ? `${installed.shop.replace(/\/$/, "")}/product/…` : globalThis.marketingBrand?.shop || "https://shop.example/product/…", hint: "Open the book in your shop and copy the address from the browser.", onInput: (v) => (f.paperback.shop = v.trim()) }),
      ]),
      choice("pdf", localizedBook() ? "Free PDF" : "Free Khmer PDF", "Readers give an email or phone number to download it", () => fileOrLink("pdf", "files", "application/pdf", "Upload the PDF", 100)),
      choice("audio", "Audiobook", "Readers give an email or phone number to listen", () => [
        h("div", { class: "nbw-field" },
          h("span", { class: "nbw-legend", id: "nbw-audio-lang", text: "Language" }),
          h("div", { class: "nbw-segmented", role: "radiogroup", "aria-labelledby": "nbw-audio-lang" },
            ...(localizedBook() && Object.keys(languagePacks).length
              ? Object.entries(languagePacks).map(([code, pack]) => [code, pack.name])
              : [["en", "English"], ["km", "Khmer"]]).map(([value, label]) => {
              const radio = h("input", { type: "radio", name: "nbw-audio-language", value, checked: f.audio.language === value });
              radio.addEventListener("change", () => {
                f.audio.language = value;
                persist();
                schedulePreview();
              });
              return h("label", {}, radio, label);
            }),
          ),
        ),
        ...fileOrLink("audio", "media", "audio/mpeg,audio/mp4,audio/x-m4a,.mp3,.m4a", "Upload the audio file (MP3 or M4A)", 200),
      ]),
      note("The PDF and audio links are hidden on the public page. Readers see a short form, and email addresses appear in Members with a download label."),
    );
  }
  function checkFormats() {
    const f = state.formats;
    if (!f.paperback.on && !f.pdf.on) return { message: "Choose the printed book, the free PDF, or both." };
    if (f.paperback.on) {
      if (!/^\d+(\.\d{1,2})?$/.test(f.paperback.price.trim()) || Number(f.paperback.price) <= 0) return { field: "price", message: "Enter the price as a number, for example 3.00." };
      if (!isURL(f.paperback.shop)) return { field: "shop", message: "Paste the full shop link, starting with https://." };
    }
    if (f.pdf.on && !isURL(f.pdf.url)) return { field: "pdf-url", message: "Upload the PDF or paste its link (starting with https://)." };
    if (f.audio.on && !isURL(f.audio.url)) return { field: "audio-url", message: "Upload the audio file or paste its link (starting with https://)." };
    return null;
  }

  // ---------- 4. Words ----------
  function stepWords() {
    const w = state.words;
    const ex = library[0] || {};
    const filled = ["tagline", "summary", "introHeading", "intro", "audience", "closing"].some((k) => w[k].trim()) || w.themes.some((t) => t[0] || t[1]);
    const aiBox = h("div", {});
    const aiButton = h("button", { class: "nbw-btn nbw-btn-primary", type: "button", disabled: !status.ai, onclick: () => (filled ? confirmReplace() : draft()) }, icon.spark(), filled ? "Redraft with AI" : "Draft with AI");
    const confirmReplace = () =>
      aiBox.replaceChildren(
        h("div", { class: "nbw-ai-confirm" },
          h("span", { text: "This replaces the text below." }),
          h("button", { class: "nbw-btn nbw-btn-primary", type: "button", text: "Replace text", onclick: () => draft() }),
          h("button", { class: "nbw-btn", type: "button", text: "Keep my text", onclick: () => aiBox.replaceChildren() }),
        ),
      );
    async function draft() {
      aiBox.replaceChildren(h("div", { class: "nbw-progress" }, h("span", { class: "nbw-spinner", "aria-hidden": "true" }), h("span", { role: "status", text: "Writing a draft in Khmer… about 20 seconds." })));
      aiButton.disabled = true;
      try {
        const f = state.formats;
        const text = await api(prefix + "suggest", {
          method: "POST",
          body: JSON.stringify({
            title: state.book.title,
            englishTitle: state.book.englishTitle,
            author: state.book.author,
            about: state.book.about,
            audience: state.book.audienceNote,
            formats: { paperback: f.paperback.on, pdf: f.pdf.on, audio: f.audio.on ? f.audio.language : null },
          }),
        });
        Object.assign(state.words, text);
        state.aiUsed = true;
        state.reviewed = false;
        persist();
        show(state.step, false);
        ui.main.querySelector("[data-ai-done]")?.focus();
      } catch (problem) {
        aiBox.replaceChildren(note(problem.message, true));
        aiButton.disabled = !status.ai;
      }
    }
    const aiPanel = h("div", { class: "nbw-ai" },
      h("p", {},
        h("strong", { text: "Let AI write a first draft" }),
        status.ai
          ? state.book.about.trim().length < 40
            ? "Add a few sentences about the book in step 1 first, so the draft is based on real facts."
            : "It uses your notes from step 1 and the style of your other book pages."
          : "AI drafting is not set up on this site yet. Write the text yourself using the examples.",
      ),
      aiButton,
    );
    if (status.ai && state.book.about.trim().length < 40) aiButton.disabled = true;
    const themes = w.themes.map((t, i) =>
      h("div", { class: "nbw-topic" },
        field({ id: `theme-${i}-title`, label: `Topic ${i + 1}`, km: true, value: t[0], onInput: (v) => (w.themes[i][0] = v), max: 40, example: i === 0 ? ex.themes?.[0]?.[0] : null }),
        field({ id: `theme-${i}-text`, label: "One sentence about it", km: true, multiline: true, rows: 2, value: t[1], onInput: (v) => (w.themes[i][1] = v), max: 160 }),
      ),
    );
    return stepShell(
      "Write the words",
      localizedBook() ? "Write the reader-facing copy in the publication language." : "Short and clear works best. Each box shows an example from another book.",
      localizedBook() ? null : aiPanel,
      aiBox,
      state.aiUsed ? h("div", { tabindex: "-1", "data-ai-done": "" }, note("AI drafted this text. Read every line and fix anything that is not true or does not sound right before you publish.", true)) : null,
      field({ id: "tagline", label: "Short phrase under the title", optional: true, km: true, value: w.tagline, onInput: (v) => (w.tagline = v), max: 50, example: ex.headline }),
      field({ id: "summary", label: "Summary", hint: "One or two sentences. This also shows when the page is shared.", km: true, multiline: true, rows: 3, value: w.summary, onInput: (v) => (w.summary = v), max: 220, example: ex.summary }),
      h("h3", { class: "nbw-section-title", text: "About the book" }),
      field({ id: "introHeading", label: "Heading", km: true, value: w.introHeading, onInput: (v) => (w.introHeading = v), max: 40, example: ex.introHeading }),
      field({ id: "intro", label: "Introduction", hint: "Two to four sentences.", km: true, multiline: true, rows: 5, value: w.intro, onInput: (v) => (w.intro = v), max: 600 }),
      h("h3", { class: "nbw-section-title", text: "Three things readers will learn" }),
      ...themes,
      h("h3", { class: "nbw-section-title", text: "Who it's for and the closing line" }),
      field({ id: "audience", label: "Who it's for", km: true, multiline: true, rows: 3, value: w.audience, onInput: (v) => (w.audience = v), max: 260, example: ex.audience }),
      field({ id: "closing", label: "Closing invitation", hint: "One sentence near the end of the page.", km: true, multiline: true, rows: 2, value: w.closing, onInput: (v) => (w.closing = v), max: 180, example: ex.closing }),
      localizedBook() ? null : note("The Launch look adds questions for the editions you offer. You can edit them in Ghost."),
    );
  }
  function checkWords() {
    const w = state.words;
    for (const [key, label] of [["summary", "a summary"], ["introHeading", "a heading for the introduction"], ["intro", "the introduction"]])
      if (!w[key].trim()) return { field: key, message: localizedBook() ? `Add ${label}.` : `Add ${label}, or use Draft with AI.` };
    for (let i = 0; i < 3; i++) {
      if (!w.themes[i][0].trim()) return { field: `theme-${i}-title`, message: `Add topic ${i + 1}.` };
      if (!w.themes[i][1].trim()) return { field: `theme-${i}-text`, message: `Add a sentence about topic ${i + 1}.` };
    }
    if (!w.audience.trim()) return { field: "audience", message: "Say who the book is for." };
    if (!w.closing.trim()) return { field: "closing", message: "Add a closing invitation." };
    return null;
  }

  // ---------- 5. Look ----------
  const LOOKS = [
    ["showcase", "Showcase", "Big mockups and a section for each format, in your book's colour."],
    ["spotlight", "Spotlight", "A centred launch page with a book, tablet and phone together."],
    ["bento", "Bento", "Rounded tiles of different sizes, each with a mockup."],
    ["split", "Split", "The book stays in view on the left while the page scrolls."],
    ["launch", "Launch", "Floating book, cool-grey diagonal and alternating format sections."],
    ["author", "Author", "Floating book with a formal byline and room for an author portrait."],
    ["storybook", "Storybook", "Alternating picture bands, playful shapes and room for bonus activities."],
    ["tactile", "Tactile", "Warm paper and soft rounded cards."],
    ["editorial", "Editorial", "Crisp white with a large title, like a magazine."],
    ["night", "Night", "Dark and calm, good for audiobooks."],
  ];
  function stepLook() {
    if (localizedBook()) return stepShell(
      "Showcase layout",
      "Each format has its own section. The page uses your book images, colours and publication language.",
      h("img", {src:prefix+"looks/showcase.svg", alt:"Showcase layout example", width:640, height:430}),
    );
    const hasMockups = state.mockups.status === "done";
    const picker = h("fieldset", { class: "nbw-variants", hidden: true });
    const updateVariants = async () => {
      const { campaignVariants } = await import(prefix + "campaign-variants.mjs");
      const choices = campaignVariants[state.look];
      picker.hidden = !choices;
      if (!choices) return;
      const key = state.look.replace("custom-book-landing-", "");
      const card = grid.querySelector('input[name="nbw-look"]:checked').closest(".nbw-look");
      card.after(picker);
      picker.replaceChildren(
        h("legend", { text: "Choose a variation" }),
        h("label", { class: "nbw-variant-auto" },
          variantRadio("", "Surprise me"), "Surprise me"),
        h("div", { class: "nbw-variant-grid" }, ...Object.entries(choices).map(([id, name]) =>
          h("label", { class: "nbw-variant" },
            h("img", { src: `${prefix}looks/${key}-${id}.svg`, alt: "", loading: "lazy", width: 320, height: 215 }),
            h("span", {}, variantRadio(id, name), name),
          ),
        )),
      );
    };
    const variantRadio = (value, name) => h("input", {
      type: "radio", name: "nbw-variant", value, checked: state.variant === value, "aria-label": name,
      onchange: () => {
        state.variant = value;
        state.reviewed = false;
        persist();
      },
    });
    const refreshVariants = () => updateVariants().catch(() => setStatus("The variations could not be loaded. Reopen the Look step to try again."));
    const testimonials = h("input", { type: "checkbox", checked: Boolean(state.testimonials), id: "nbw-testimonials" });
    testimonials.addEventListener("change", () => {
      state.testimonials = testimonials.checked;
      persist();
      schedulePreview();
    });
    const grid = h("div", { class: "nbw-looks", role: "group", "aria-label": "Look" },
        ...LOOKS.map(([key, name, text]) => {
          const template = `custom-book-landing-${key}`;
          const radio = h("input", { type: "radio", name: "nbw-look", value: template, checked: state.look === template });
          radio.addEventListener("change", () => {
            state.look = template;
            state.variant = "";
            state.reviewed = false;
            refreshVariants();
            persist();
            schedulePreview();
          });
          const src = `${prefix}looks/${key}.svg`;
          const preview = h("button", {
            class: "nbw-look-preview", type: "button", "aria-label": `Preview ${name}`, "aria-haspopup": "dialog",
            onclick: async () => {
              try {
                const { openLookPreview } = await import(prefix + "look-preview.mjs");
                await openLookPreview({ key, name, src });
              } catch {
                setStatus("The preview could not be loaded. Try again.");
              }
            },
          }, h("img", { src, alt: "", loading: "lazy", width: 640, height: 430 }), h("span", { text: "View preview" }));
          return h("div", { class: "nbw-look" },
            preview,
            h("label", { class: "nbw-look-choice" }, radio,
              h("span", { class: "nbw-look-copy" },
                h("strong", {}, name, key === "showcase" ? h("span", { class: "nbw-badge", text: "Recommended" }) : null),
                h("span", { text }),
              ),
            ),
          );
        }),
    );
    refreshVariants();
    return stepShell(
      "Choose a look",
      hasMockups ? "All looks use the same words and buttons. You can change the look later in Page settings → Template." : "Looks that use mockups will use your flat cover until you make the mockups.",
      grid,
      h("label", { class: "nbw-confirm", for: "nbw-testimonials" }, testimonials,
        h("span", { text: "Add instructions for optional testimonials. Only verified quotes you add in the editor appear on the page." })),
    );
  }

  // ---------- 6. Address ----------
  let availabilityTimer = null,
    availability = { state: "", message: "" };
  function stepAddress() {
    if (!state.slugEdited && !state.slug) state.slug = slugify(state.book.englishTitle || (localizedBook() ? state.book.title : ""));
    const message = h("p", { class: "nbw-availability", "data-state": availability.state, role: "status", text: availability.message });
    const url = h("p", { class: "nbw-url", text: state.slug ? landingURL(state.slug) : "" });
    const input = h("input", { type: "text", id: "nbw-slug", value: state.slug, autocomplete: "off", spellcheck: false, autocapitalize: "off", "aria-describedby": "nbw-slug-hint" });
    const check = () => {
      clearTimeout(availabilityTimer);
      const name = state.slug;
      url.textContent = name ? landingURL(name) : "";
      if (!name) {
        availability = { state: "", message: "" };
        message.textContent = "";
        return;
      }
      availability = { state: "wait", message: "Checking…" };
      message.dataset.state = "wait";
      message.textContent = "Checking…";
      availabilityTimer = setTimeout(async () => {
        try {
          const r = await api(`${prefix}availability?name=${encodeURIComponent(name)}${state.page?.id ? `&id=${state.page.id}` : ""}`);
          if (name !== state.slug) return;
          availability = { state: r.available ? "ok" : "bad", message: r.message + (r.suggestion ? ` Try “${r.suggestion}”.` : "") };
        } catch (problem) {
          availability = { state: "bad", message: problem.message };
        }
        message.dataset.state = availability.state;
        message.textContent = availability.message;
      }, 350);
    };
    input.addEventListener("input", () => {
      const clean = input.value.toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/-{2,}/g, "-").slice(0, 63);
      if (clean !== input.value) input.value = clean;
      state.slug = clean.replace(/^-/, "");
      state.slugEdited = true;
      persist();
      check();
    });
    queueMicrotask(check);
    return stepShell(
      "Choose the web address",
      `Every book page gets its own address. Use English letters, numbers and hyphens, and keep it short.`,
      h("div", { class: "nbw-field" },
        h("label", { for: "nbw-slug", text: "Address" }),
        h("p", { class: "nbw-hint", id: "nbw-slug-hint", text: "For example: field-notes, small-gardens, reading-together." }),
        h("div", { class: "nbw-address" }, input, h("span", { text: landingBase ? "/" : `.${landingDomain}` })),
        message,
        url,
      ),
      note("If you change the address after the page is shared, old links stop working. Choose carefully."),
    );
  }
  function checkAddress() {
    if (!state.slug) return { field: "slug", message: "Choose an address for the page." };
    if (availability.state === "wait") return { field: "slug", message: "Still checking the address. Try again in a moment." };
    if (availability.state === "bad") return { field: "slug", message: availability.message };
    return null;
  }

  // ---------- 7. Preview and publish ----------
  function bookObject() {
    const b = state.book,
      f = state.formats,
      w = state.words;
    return {
      key: state.slug,
      slug: state.slug,
      title: b.title.trim(),
      englishTitle: b.englishTitle.trim(),
      headline: w.tagline.trim() || b.title.trim(),
      author: b.author.trim(),
      summary: w.summary.trim(),
      price: f.paperback.on ? readerPrice(f.paperback.price) : null,
      shop: f.paperback.on ? f.paperback.shop.trim() : null,
      pdf: f.pdf.on ? f.pdf.url.trim() : null,
      audio: f.audio.on ? { url: f.audio.url.trim(), language: f.audio.language } : null,
      cover: state.cover?.src,
      introHeading: w.introHeading.trim(),
      intro: w.intro.trim(),
      themes: w.themes.map(([t, d]) => [t.trim(), d.trim()]),
      audience: w.audience.trim(),
      closing: w.closing.trim(),
      sources: [],
      testimonials: Boolean(state.testimonials),
    };
  }
  function ctxObject() {
    const images = state.mockups.status === "done" ? state.mockups.images : {};
    const cover = state.cover ? { src: state.cover.src, size: state.cover.size } : null;
    // Rotate scene sets between books so pages built with one look differ.
    const index = [...state.slug].reduce((n, c) => n + c.charCodeAt(0), 0) % 4;
    return {
      related: library.filter((b) => b.slug !== state.slug).slice(0, 3),
      index,
      image: (...scenes) => scenes.map((scene) => images[scene]).find(Boolean) || cover,
      colors: state.colors || { button: "#c74725", tint: "#fbefea", deep: "#2b1a14" },
    };
  }
  let saving = Promise.resolve();
  function savePage(status) {
    const pending = saving.then(() => writePage(status));
    saving = pending.catch(() => {});
    return pending;
  }
  async function writePage(status) {
    await bookLanguageReady;
    const [{ pageBuilders, localizedShowcasePage, withTestimonials }, { document: toLexical }, variants, social] = await Promise.all([
      import(prefix + "book-pages.mjs"), import(prefix + "cards.mjs"),
      import(prefix + "campaign-variants.mjs"), import(prefix + "social-image.mjs"),
    ]);
    const book = bookObject();
    const { slug, variant: choice, colors } = state;
    const template = bookLook();
    const revision = JSON.stringify([book, template, choice, colors, language]);
    const images = state.mockups.status === "done" ? state.mockups.images : {};
    const ctx = ctxObject();
    const current = state.page?.id && (await api(`/ghost/api/admin/pages/${state.page.id}/?fields=id,updated_at,custom_template&include=tags`)).pages[0];
    const { campaignVariants, variantTag, isVariantTag, variantFromTags, chooseLookVariant, variantForNewPage } = variants;
    const options = campaignVariants[template];
    const savedVariant = current?.custom_template === template ? variantFromTags(template, current.tags) : undefined;
    const variant = !choice && savedVariant === undefined
      ? await variantForNewPage(template, slug, api)
      : chooseLookVariant(template, { key: slug, choice, saved: savedVariant });
    const tags = (current?.tags || []).map((tag) => tag.name).filter((name) => name && !isVariantTag(name));
    const { renderSocialImage, shareInput, SOCIAL_IMAGE_VERSION } = social;
    if (localizedBook() && !bookCopy)
      throw new Error("Add a book language pack to the contact service before saving this page.");
    const cards = localizedBook() ? localizedShowcasePage(book, ctx, bookCopy, language)
      : pageBuilders[template](book, {...ctx, variant});
    const lexical = toLexical(withTestimonials(cards, book.testimonials));
    const look = template.replace("custom-book-landing-", "");
    const savedArt = shareInput({ lexical, title: book.title, custom_template: template }).art;
    const shareArt = (options && savedArt) ||
      (images.hero || images["hero-pages"])?.src || book.cover;
    const shareKey = JSON.stringify([SOCIAL_IMAGE_VERSION, template, variant, book.title, book.summary, shareArt, colors, slug]);
    if (state.socialImage?.key !== shareKey) {
      const rendered = await renderSocialImage({look, variant, title: book.title,
        subtitle: book.summary, art: shareArt, colors, address: landingURL(slug)});
      const src = await upload("images", rendered.blob, `${slug}-social.png`);
      state.socialImage = {key: shareKey, src};
    }
    if (revision !== JSON.stringify([bookObject(), bookLook(), state.variant, state.colors, language]))
      throw new Error("The page details changed while its image was being prepared. Return to Preview to save the latest version.");
    const page = {
      title: book.title,
      slug,
      lexical,
      custom_template: template,
      custom_excerpt: book.summary.slice(0, 300),
      meta_title: book.title,
      meta_description: book.summary.slice(0, 500),
      feature_image: state.socialImage.src,
      feature_image_alt: book.title,
      og_image: state.socialImage.src,
      twitter_image: state.socialImage.src,
      show_title_and_feature_image: false,
      tags: [...new Set(["#gathered-type-landing", "#gathered-type-wizard", ...tags, ...(variant ? [variantTag(variant)] : [])])],
      status,
    };
    let saved;
    if (current) {
      saved = (await api(`/ghost/api/admin/pages/${current.id}/`, { method: "PUT", body: JSON.stringify({ pages: [{ ...page, updated_at: current.updated_at }] }) })).pages[0];
    } else saved = (await api("/ghost/api/admin/pages/", { method: "POST", body: JSON.stringify({ pages: [page] }) })).pages[0];
    state.page = { id: saved.id, uuid: saved.uuid, status: saved.status, slug: saved.slug };
    persist();
    return saved;
  }
  function stepPublish() {
    const section = stepShell("Check your page, then publish", "This is the real page, saved as a draft. Scroll inside each preview to see all of it.");
    section.dataset.wide = "";
    const area = h("div", {}, h("div", { class: "nbw-progress" }, h("span", { class: "nbw-spinner", "aria-hidden": "true" }), h("span", { role: "status", text: "Saving your draft and building the preview…" })));
    section.append(area);
    savePage("draft")
      .then((saved) => area.replaceChildren(...publishPanel(saved)))
      .catch((problem) =>
        area.replaceChildren(
          note([problem.message, " ", problem.status === 409 || problem.status === 422 ? h("button", { class: "nbw-link", type: "button", text: "Change the address", onclick: () => show(5) }) : h("button", { class: "nbw-link", type: "button", text: "Try again", onclick: () => show(state.step, false) })], true),
        ),
      );
    return section;
  }
  // A real-size page scaled down to fit its column (fit: follow the column).
  function frame(src, width, height, scale, fit = false) {
    const iframe = h("iframe", { src, title: `Preview at ${width} pixels wide`, loading: "lazy", style: `width:${width}px;height:${height}px` });
    const box = h("div", { class: "nbw-frame" }, iframe);
    const size = (s) => {
      iframe.style.transform = `scale(${s})`;
      box.style.width = `${Math.round(width * s)}px`;
      box.style.height = `${Math.round(height * s)}px`;
    };
    size(scale);
    // Watch the column (not the frame) once the frame is on the page.
    if (fit)
      requestAnimationFrame(() =>
        new ResizeObserver(([entry]) => {
          const column = entry.contentRect.width;
          if (column > 0) size(Math.min(0.7, column / width));
        }).observe(box.parentElement),
      );
    return box;
  }
  function publishPanel(saved) {
    const src = `/p/${saved.uuid}/?v=${Date.now()}`;
    const f = state.formats;
    const checks = [
      [state.mockups.status === "done", state.mockups.status === "done" ? "3D mockups made from your cover" : "Using the flat cover (no mockups)"],
      [true, f.paperback.on ? `Buy button goes to ${f.paperback.shop}` : "No printed-book button"],
      [true, f.pdf.on ? "Free PDF is behind the email or phone form" : "No PDF"],
      [true, f.audio.on ? `${audioLanguageName(f.audio.language)} audiobook is behind the email or phone form` : "No audiobook"],
      [true, `Address: ${landingURL(state.slug)}`],
    ];
    const reviewed = h("input", { type: "checkbox", checked: state.reviewed, id: "nbw-reviewed" });
    const publish = h("button", { class: "nbw-btn nbw-btn-primary", type: "button", text: "Publish now", disabled: !state.reviewed });
    const draftClose = h("button", { class: "nbw-btn", type: "button", text: "Keep as draft and close", onclick: () => ui.dialog.close() });
    const edit = h("a", { class: "nbw-btn", href: `#/editor/page/${saved.id}`, onclick: () => ui.dialog.close() }, "Fine-tune in the page editor");
    reviewed.addEventListener("change", () => {
      state.reviewed = reviewed.checked;
      publish.disabled = !reviewed.checked;
      persist();
    });
    publish.addEventListener("click", async () => {
      publish.disabled = true;
      publish.textContent = "Publishing…";
      setStatus("");
      try {
        const live = await savePage("published");
        finish(live);
      } catch (problem) {
        setStatus(problem.message);
        publish.disabled = false;
        publish.textContent = "Publish now";
      }
    });
    return [
      h("div", { class: "nbw-previews" },
        h("div", { class: "nbw-frame-column" }, h("p", { class: "nbw-frame-label", text: "Computer" }), frame(src, 1280, 860, 0.5, true)),
        h("div", {}, h("p", { class: "nbw-frame-label", text: "Phone" }), frame(src, 390, 844, 0.6)),
      ),
      h("ul", { class: "nbw-checks" }, ...checks.map(([ok, text]) => h("li", { "data-warn": ok ? null : true }, ok ? icon.check() : icon.alert(), h("span", { text })))),
      h("label", { class: "nbw-confirm", for: "nbw-reviewed" }, reviewed, h("span", { text: state.aiUsed ? "I have read all the text (including the AI draft) and it is correct." : "I have read all the text and it is correct." })),
      h("div", { class: "nbw-publish" }, publish, draftClose, edit),
    ];
  }
  function finish(page) {
    const url = landingURL(page.slug);
    const copy = h("button", { class: "nbw-btn", type: "button", text: "Copy link" });
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(url);
        copy.textContent = "Link copied";
      } catch {
        copy.textContent = url;
      }
    });
    const again = h("button", {
      class: "nbw-btn nbw-btn-quiet",
      type: "button",
      text: "Start another book",
      onclick: () => {
        state = blank();
        availability = { state: "", message: "" };
        persist();
        show(0);
      },
    });
    ui.aside.hidden = true;
    ui.next.hidden = true;
    ui.back.hidden = true;
    ui.main.replaceChildren(
      h("section", { class: "nbw-done" },
        h("div", { class: "nbw-done-mark" }, icon.check()),
        h("h2", { tabindex: "-1", text: "Your book page is live" }),
        h("span", { class: "nbw-url", text: url }),
        h("div", { class: "nbw-done-actions" },
          h("a", { class: "nbw-btn nbw-btn-primary", href: url, target: "_blank", rel: "noopener" }, "Open the page", icon.external()),
          copy,
          h("a", { class: "nbw-btn", href: `#/editor/page/${page.id}`, onclick: () => ui.dialog.close() }, "Edit page"),
          again,
        ),
      ),
    );
    ui.main.querySelector("h2").focus();
    clearTimeout(saveTimer);
    try { localStorage.removeItem(STORE); } catch {}
  }

  // ---------- Live preview ----------
  let previewFrame = 0;
  function schedulePreview() {
    cancelAnimationFrame(previewFrame);
    previewFrame = requestAnimationFrame(renderPreview);
  }
  function renderPreview() {
    if (!ui.aside || ui.aside.hidden) return;
    const b = state.book,
      w = state.words,
      f = state.formats,
      c = state.colors || { tint: "#fbefea", button: "#c74725", accent: "#c74725" };
    const hero = state.mockups.status === "done" ? state.mockups.images.hero : null;
    const image = hero ? h("img", { src: hero.src, alt: "" }) : state.cover ? h("img", { src: state.cover.src, alt: "", style: "max-height:170px" }) : h("div", { class: "nbw-ph-cover" });
    const buttons = [];
    const copy = localizedBook() ? (bookCopy || {buy:"Buy the book",readPdf:"Read the free PDF",shop:"Bookshop",title:"Book title",summary:"The summary will appear here."})
      : {buy:"ទិញសៀវភៅ",readPdf:"អាន PDF ឥតគិតថ្លៃ",shop:"ហាងសៀវភៅ",title:"ចំណងជើងសៀវភៅ",summary:"សេចក្ដីសង្ខេបនឹងបង្ហាញនៅទីនេះ។"};
    if (f.paperback.on) buttons.push(h("span", { class: "nbw-ph-buy", lang: language, text: `${copy.buy}${f.paperback.price ? ` · ${localizedBook() ? readerPrice(f.paperback.price) : "$" + f.paperback.price}` : ""}` }));
    if (f.pdf.on) buttons.push(h("span", { class: f.paperback.on ? "nbw-ph-pdf" : "nbw-ph-buy", lang: language, text: copy.readPdf }));
    ui.aside.replaceChildren(
      h("h2", { text: "Live preview" }),
      h("div", { class: "nbw-phone" },
        h("div", { class: "nbw-screen" },
          h("div", { class: "nbw-ph-nav" }, !installed && globalThis.marketingBrand?.logo === "" ? h("span", { text: globalThis.marketingBrand.name }) : h("img", { src: installed?.logo ?? globalThis.marketingBrand?.logo ?? prefix + "logo.png", alt: installed?.logoAlt || globalThis.marketingBrand?.name || "Gathered Type" }), h("span", { lang: language, text: copy.shop })),
          h("div", { class: "nbw-ph-hero", style: `--tint:${c.tint};--button:${c.button};--accent:${c.button}` },
            image,
            h("p", { class: `nbw-ph-title${b.title ? "" : " nbw-ph-empty"}`, lang: language, text: b.title || copy.title }),
            w.tagline ? h("p", { class: "nbw-ph-tagline", lang: language, text: w.tagline }) : null,
            h("p", { class: `nbw-ph-summary${w.summary ? "" : " nbw-ph-empty"}`, lang: language, text: w.summary || copy.summary }),
            b.author ? h("p", { class: "nbw-ph-author", lang: language, text: b.author }) : null,
            buttons.length ? h("div", { class: "nbw-ph-buttons" }, ...buttons) : null,
          ),
          w.introHeading || w.intro ? h("div", { class: "nbw-ph-more", lang: language }, h("h3", { text: w.introHeading }), w.intro) : null,
        ),
      ),
      h("p", { class: "nbw-aside-note", text: "A quick sketch of the top of the page on a phone. The last step shows the real page." }),
    );
  }

  window.gatheredTypeNewBook = open;
})();
