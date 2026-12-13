// Product copy only: do not change routes, API identifiers or authored content.
(() => {
  "use strict";
  if (window.__gatheredTypeBranding) return;
  window.__gatheredTypeBranding = true;
  const useSiteIcon = true;
  const legacyBrand = "Gathered Type Marketing";
  const defaultBrand = window.marketingBrand?.name || legacyBrand;
  let brand = defaultBrand;
  let brandIcon = window.marketingBrand?.icon ?? "/admin/gathered-type/landing/favicon.png";
  const excluded = 'script,style,textarea,pre,code,[contenteditable],.koenig-editor,.ProseMirror,.CodeMirror,.cm-editor,a[href*="/editor/"],[data-plp-engine-version],[data-engine-credit]';
  const brandedText = (value) => /\bGhost\b|Gathered Type Marketing/.test(value) || (brand !== defaultBrand && value.includes(defaultBrand));
  const copy = (value) => value.split(brand).join("\uE000").split(defaultBrand).join("\uE000")
    .replace(/Powered by Ghost|\bGhost\b(?:\s*\(Pro\)|\s+Pro)?|Gathered Type Marketing/g, "\uE000")
    .split("\uE000").join(brand);
  function brandMark(parent) {
    if (parent.querySelector("[data-plp-brand-mark]")) return;
    const original = parent.querySelector('svg,[style*="mask-image"]');
    if (!original) return;
    original.style.display = "none";
    if (!brandIcon) return;
    const image = document.createElement("img");
    image.src = brandIcon;
    image.alt = "";
    image.width = 18;
    image.height = 18;
    image.dataset.plpBrandMark = "";
    image.style.cssText = "display:inline-block;flex:none;vertical-align:middle;margin-right:6px";
    original.before(image);
  }
  function apply(node) {
    if (node.nodeType === Node.TEXT_NODE) {
      const parent = node.parentElement;
      if (!parent || parent.closest(excluded) || !brandedText(node.nodeValue)) return;
      const action = parent.closest('a,button,[role="menuitem"]');
      if (action && /About Ghost|Powered by Ghost/.test(action.textContent)) brandMark(action);
      let value = copy(node.nodeValue);
      if (parent.tagName === "TITLE") value = value.replace(`${brand} Admin - ${brand}`, brand);
      if (value !== node.nodeValue) node.nodeValue = value;
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE || node.closest(excluded)) return;
    for (const key of ["title", "aria-label", "alt", "placeholder"]) {
      const value = node.getAttribute(key);
      if (value && brandedText(value) && copy(value) !== value) node.setAttribute(key, copy(value));
    }
    for (const child of [...node.childNodes]) apply(child);
  }
  let about;
  async function openAbout() {
    if (!about) {
      about = document.createElement("dialog");
      about.className = "plp-studio";
      about.setAttribute("aria-labelledby", "plp-about-title");
      const header = document.createElement("header");
      header.className = "plp-studio-head";
      const title = document.createElement("h2");
      title.id = "plp-about-title";
      title.textContent = brand;
      const close = document.createElement("button");
      close.type = "button";
      close.className = "plp-close";
      close.textContent = "Close";
      close.onclick = () => about.close();
      header.append(title, close);
      const body = document.createElement("div");
      body.className = "plp-studio-body";
      const intro = document.createElement("p");
      intro.textContent = "Create landing pages, share resources and manage email updates.";
      const settings = document.createElement("p");
      settings.textContent = "Change the product name in Settings → General → Title. Reload open admin tabs after changing it.";
      const version = document.createElement("p");
      version.dataset.plpEngineVersion = "";
      version.setAttribute("role", "status");
      version.textContent = "Loading version…";
      const credit = document.createElement("p");
      credit.dataset.engineCredit = "";
      const link = document.createElement("a");
      link.href = "https://ghost.org";
      link.textContent = "https://ghost.org";
      credit.append("This app uses a modified version of Ghost®. Ghost Foundation does not provide or endorse this service. Ghost is a trademark of Ghost Foundation - ", link);
      body.append(intro, settings, version, credit);
      about.append(header, body);
      document.body.append(about);
    }
    if (!about.open) about.showModal();
    const version = about.querySelector("[data-plp-engine-version]");
    try {
      const response = await fetch("/admin/api/admin/config/", { credentials: "same-origin" });
      if (!response.ok) throw new Error();
      const data = await response.json();
      const engine = data.config?.version;
      if (!/^\d+\.\d+\.\d+(?:[-+].*)?$/.test(engine || "")) throw new Error();
      version.textContent = `Engine: Ghost® ${engine}`;
    } catch {
      version.textContent = "Version information is unavailable. Sign in and try again.";
    }
  }
  // Replace the vendor About screen, which describes the vendor's foundation,
  // with product information rather than relabelling those claims as our own.
  document.addEventListener("click", (event) => {
    const action = event.target.closest?.('a,button,[role="menuitem"]');
    if (!action || !["About Ghost", "About " + defaultBrand, "About " + brand].includes(action.textContent.trim())) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    openAbout();
  }, true);
  function aboutRoute() {
    if (!/^#\/about\/?(?:\?|$)/.test(location.hash)) return;
    location.hash = "/dashboard";
    openAbout();
  }
  window.addEventListener("hashchange", aboutRoute);
  new MutationObserver((changes) => {
    for (const change of changes) {
      if (change.type === "childList") for (const node of change.addedNodes) apply(node);
      else apply(change.target);
    }
  }).observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["title", "aria-label", "alt", "placeholder"] });
  apply(document.documentElement);
  fetch("/admin/api/admin/site/", { credentials: "same-origin" }).then((response) => response.ok ? response.json() : null).then((data) => {
    const name = data?.site?.title?.trim();
    if (name && name !== "Ghost") brand = name;
    if (about) about.querySelector("#plp-about-title").textContent = brand;
    if (useSiteIcon && data?.site?.icon) {
      const icon = new URL(data.site.icon, location.origin);
      if (["http:", "https:"].includes(icon.protocol)) {
        brandIcon = icon.href;
        for (const image of document.querySelectorAll("img[data-plp-brand-mark]")) image.src = brandIcon;
        let links = [...document.querySelectorAll('link[rel="icon"],link[rel="apple-touch-icon"]')];
        if (!links.length) {
          const link = document.createElement("link");
          link.rel = "icon";
          document.head.append(link);
          links = [link];
        }
        for (const link of links) link.href = icon.href;
      }
    }
    for (const meta of document.querySelectorAll('meta[name="application-name"],meta[name="apple-mobile-web-app-title"]')) meta.content = brand;
    apply(document.documentElement);
  }).catch(() => {});
  aboutRoute();
  window.gatheredTypeAbout = openAbout;
})();
