import { writeFileSync } from "node:fs";
import { campaignVariants } from "../page-studio/public/campaign-variants.mjs";

// Draw abstract page previews from ordinary rectangles. No sample book art is needed.
const looks = {
  tactile: ["#ede3d4", "#a6543e", 0],
  editorial: ["#f1eddf", "#304050", 1],
  night: ["#26253a", "#a68bae", 2],
  showcase: ["#dcece5", "#336d63", 0],
  spotlight: ["#e3ebf4", "#506c9f", 1],
  bento: ["#f3dfd5", "#986042", 2],
  split: ["#d9eae4", "#3e6757", 1],
  launch: ["#f3e9d6", "#9a6640", 0],
  author: ["#e4e5ef", "#595789", 1],
  storybook: ["#efe5d1", "#5f6b45", 2],
};

// Variants keep the structure of the layout and vary the accent.
const variantColors = ["#476e66", "#8b5467", "#6d6838"];
const output = new URL("../page-studio/public/looks/", import.meta.url);
for (const [look, [background, color, pose]] of Object.entries(looks)) {
  draw(look, background, color, pose);
  draw(look + "-large", background, color, pose);
  const variants = Object.keys(campaignVariants["custom-book-landing-" + look] || {});
  for (const [index, variant] of variants.entries()) {
    draw(look + "-" + variant, background, variantColors[index], pose);
  }
}

function draw(name, background, color, pose) {
  const bookX = [225, 440, 230][pose];
  const copyX = pose === 1 ? 108 : 186;
  const copyY = pose === 1 ? 154 : 235;
  const bookY = pose === 1 ? 110 : 97;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 430">
<rect width="640" height="430" fill="${background}"/>
<rect x="55" y="29" width="530" height="372" rx="12" fill="#fcfaf5"/>
<path d="M55 68h530" stroke="${color}" opacity=".35"/>
<rect x="82" y="44" width="78" height="8" rx="4" fill="${color}"/>
<rect x="521" y="44" width="37" height="8" rx="4" fill="${color}" opacity=".5"/>
<rect x="${bookX}" y="${bookY}" width="70" height="105" rx="4" fill="${color}"/>
<path d="M${bookX + 15} ${bookY + 18}h40v44h-40z" fill="none" stroke="#fff" opacity=".66"/>
<rect x="${copyX}" y="${copyY}" width="164" height="13" rx="5" fill="${color}"/>
<rect x="${copyX}" y="${copyY + 26}" width="125" height="6" rx="3" fill="${color}" opacity=".55"/>
<rect x="${copyX}" y="${copyY + 48}" width="65" height="18" rx="6" fill="${color}"/>
<path d="M83 333h474" stroke="${color}" opacity=".35"/>
<rect x="83" y="350" width="139" height="21" rx="6" fill="${background}"/>
<rect x="250" y="350" width="139" height="21" rx="6" fill="${background}"/>
<rect x="418" y="350" width="139" height="21" rx="6" fill="${background}"/>
</svg>
`;
  writeFileSync(new URL(name + ".svg", output), svg);
}
