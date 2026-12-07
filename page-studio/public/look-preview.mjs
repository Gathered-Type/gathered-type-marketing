// Shared image viewer for the starter picker and the new-book wizard.
const prefix = "/ghost/gathered-type/landing/";
const outlines = new Set(["book", "campaign", "resource"]);
let viewer, title, caption, image, failure, stylesheet;

function loadStyles() {
  if (!stylesheet) stylesheet = new Promise((resolve, reject) => {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = prefix + "look-preview.css";
    link.onload = resolve;
    link.onerror = () => {
      link.remove();
      stylesheet = null;
      reject(new Error("Preview styles could not be loaded."));
    };
    document.head.append(link);
  });
  return stylesheet;
}

export async function openLookPreview({ key, name, src }) {
  await loadStyles();
  if (!viewer) {
    viewer = document.createElement("dialog");
    viewer.className = "plp-look-preview";
    viewer.setAttribute("aria-labelledby", "plp-look-preview-title");
    viewer.setAttribute("aria-describedby", "plp-look-preview-caption");
    const header = document.createElement("header");
    const copy = document.createElement("div");
    title = document.createElement("h2");
    title.id = "plp-look-preview-title";
    caption = document.createElement("p");
    caption.id = "plp-look-preview-caption";
    copy.append(title, caption);
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "Close preview";
    close.autofocus = true;
    close.onclick = () => viewer.close();
    header.append(copy, close);
    const body = document.createElement("div");
    body.className = "plp-look-preview-body";
    image = document.createElement("img");
    failure = document.createElement("p");
    failure.setAttribute("role", "status");
    failure.hidden = true;
    failure.textContent = "The image could not be loaded. Close the preview and try again.";
    image.onerror = () => {
      image.hidden = true;
      failure.hidden = false;
    };
    body.append(image, failure);
    viewer.append(header, body);
    document.body.append(viewer);
    viewer.addEventListener("click", (event) => {
      if (event.target !== viewer) return;
      const bounds = viewer.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) viewer.close();
    });
  }
  title.textContent = name;
  caption.textContent = outlines.has(key)
    ? "Layout outline. Add your own text and images in the page editor."
    : "Example page. Your page will use your own words, cover and colours.";
  image.hidden = false;
  failure.hidden = true;
  image.alt = `${name} ${outlines.has(key) ? "layout outline" : "example page"}`;
  image.src = outlines.has(key) ? src : `${prefix}looks/${key}-large.svg`;
  if (!viewer.open) viewer.showModal();
  viewer.querySelector(".plp-look-preview-body").scrollTop = 0;
}
