// Deterministic 1200×630 artwork composed from the page's saved text and real
// book art. Canvas uses the same self-hosted Khmer fonts as the public theme.
import { variantFromTags } from "./campaign-variants.mjs";
const installedLogo = "";
const landingDomain = globalThis.marketingBrand?.landingDomain || "publication.example";
const landingBase = globalThis.marketingBrand?.landingBase;
const landingURL = (slug) => landingBase ? `${landingBase}/${slug}/` : `https://${slug}.${landingDomain}/`;
const isLandingHost = (host) => host.endsWith("." + landingDomain) &&
  /^[a-z0-9-]+$/.test(host.slice(0, -landingDomain.length - 1));
const prefix = '/ghost/gathered-type/landing/';
export const SHARE_SIZE = [1200, 630];
export const SOCIAL_IMAGE_VERSION = 4;
export const SHARE_LOOKS = ['classic','tactile','editorial','night','showcase','spotlight','bento','split','launch','author','storybook'];
let fonts;
async function loadFonts() {
  if (!fonts) fonts = (async () => {
    const link = document.createElement('link');
    link.rel='stylesheet'; link.href='/assets/fonts/khmer/khmer-fonts.css';
    await new Promise((resolve,reject)=>{link.onload=resolve;link.onerror=()=>reject(Error('Khmer fonts could not be loaded. Try again.'));document.head.append(link);});
    const faces=await Promise.all(['Bayon','Content'].map(f=>document.fonts.load(`400 48px ${f}`,'សៀវភៅ Gathered Type')));
    if(faces.some(f=>!f.length))throw Error('Khmer fonts could not be loaded. Try again.');
  })().catch(e=>{fonts=null;throw e;});
  return fonts;
}
function plain(html) {const d=new DOMParser().parseFromString(String(html||''),'text/html');return d.body.textContent.trim();}
const hex=(c,fallback)=>/^#[a-f\d]{6}$/i.test(c||'')?c:fallback;
function luminance(color) {
  const [r, g, b] = color.slice(1).match(/../g).map((pair) => {
    const value = parseInt(pair, 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function shareInput(page) {
  let nodes=[];try{nodes=JSON.parse(page.lexical).root.children;}catch{}
  const header=nodes.find(n=>n.type==='header'), image=nodes.find(n=>n.type==='image');
  const cta=nodes.find(n=>n.type==='call-to-action'&&n.imageSrc);
  const look=page.custom_template?.replace('custom-book-landing-','');
  return {look:SHARE_LOOKS.includes(look)?look:'classic',variant:variantFromTags(page.custom_template,page.tags),title:page.title||plain(header?.header),
    subtitle:page.custom_excerpt||plain(header?.subheader).slice(0,240),
    art:(['spotlight','split'].includes(look)&&image?.src)||header?.backgroundImageSrc||image?.src||cta?.imageSrc||(!/-social(?:-\d+)?\.png(?:[?#]|$)/.test(page.feature_image||'')&&page.feature_image),
    address:page.canonical_url||'',colors:{tint:header?.backgroundColor,button:header?.buttonColor}};
}
async function image(src) {
  if(!src)throw Error('Add a featured image or book image to this page first.');
  // Ghost's own content is available through the admin origin as well as a campaign host.
  let url=new URL(src,location.origin);
  if(url.pathname.startsWith('/content/images/')&&(url.origin === location.origin || isLandingHost(url.hostname) || (installedLogo && url.hostname === landingDomain)))url=new URL(url.pathname,location.origin);
  const img=new Image();img.crossOrigin='anonymous';img.src=url.href;
  try{await img.decode();}catch{throw Error('The page artwork could not be loaded. Upload it to Ghost and try again.');}
  return img;
}
// Break at Khmer word boundaries; if one word is too wide, keep glyph clusters intact.
export function wrapText(ctx,text,width) {
  const words=[...new Intl.Segmenter('km',{granularity:'word'}).segment(text)].map(s=>s.segment);
  const lines=[];let line='';
  for(const word of words){
    if(ctx.measureText(line+word).width<=width){line+=word;continue;}
    if(line.trim())lines.push(line.trim());line='';
    for(const {segment} of new Intl.Segmenter('km',{granularity:'grapheme'}).segment(word)){
      if(line&&ctx.measureText(line+segment).width>width){lines.push(line.trim());line='';}line+=segment;
    }
  }
  if(line.trim())lines.push(line.trim());return lines;
}
export async function renderSocialImage({look='classic',variant='',title,subtitle='',art,colors={},address='',logo=installedLogo || (globalThis.marketingBrand?.logo ?? prefix + 'logo.png')}) {
  colors ||= {};
  await loadFonts();
  const [book,brand]=await Promise.all([art?image(art):null,logo?image(logo):null]);
  const canvas=document.createElement('canvas');[canvas.width,canvas.height]=SHARE_SIZE;
  const c=canvas.getContext('2d');c.textBaseline='alphabetic';
  const tint=hex(colors.tint,'#ecf3f7'),accent=hex(colors.button,'#c74725');
  const night=look==='night',ink=night?'#f5f0e9':'#1d1b19',muted=night?'#c9bfb5':'#57534e';
  const launchTint = look === 'launch' && variant && (luminance(tint) + 0.05) / (luminance(muted) + 0.05) < 4.5 ? '#f4f5f9' : tint;
  const bg=({tactile:'#fcfaf7',night:'#141210',showcase:tint,spotlight:'#ffffff',bento:'#f2f1ee',split:'#ffffff',launch:launchTint,author:'#fffdf9',storybook:'#fdfbf7'})[look]||'#ffffff';
  const rect=(x,y,w,h,fill,r=0)=>{c.fillStyle=fill;c.beginPath();c.roundRect(x,y,w,h,r);c.fill();};
  rect(0,0,1200,630,bg);
  let artBox=[64,154,456,426],textBox=[584,168,552,380];
  if(look==='classic')rect(0,618,1200,12,accent);
  if(look==='tactile')rect(64,148,456,432,'#f1eae0',24);
  if(look==='editorial'){artBox=[682,148,454,432];textBox=[64,168,552,380];rect(64,128,1072,2,'#1d1b19');}
  if(night){artBox=[650,158,478,410];textBox=[64,168,534,380];rect(640,148,496,432,'#211c18',24);}
  if(look==='showcase')rect(0,0,1200,128,'#ffffff');
  if(look==='spotlight'){rect(650,0,550,630,tint);artBox=[664,154,472,426];textBox=[64,168,534,380];}
  if(look==='bento'){rect(64,148,522,432,'#ffffff',24);rect(610,148,526,432,tint,24);artBox=[634,164,478,400];textBox=[88,176,474,360];}
  if(look==='split'){rect(0,0,540,630,'#eee9e1');artBox=[40,150,460,432];textBox=[604,168,532,380];rect(540,0,1,630,'#d6d0c7');}
  if(look==='launch'){
    if (variant === 'b') {
      rect(0, 0, 1200, 630, '#f4f5f9');
      c.fillStyle = '#fff';
      c.fill(new Path2D('M0 474L1200 630H0Z'));
      rect(84, 552, 25, 25, launchTint, 4);
      textBox = [64, 150, 548, 350];
      artBox = [663, 138, 435, 408];
    } else {
      c.fillStyle='#ffffff';c.beginPath();c.moveTo(0,630);c.lineTo(1200,468);c.lineTo(1200,630);c.fill();
      if(book)artBox=[76,138,430,388];
      textBox=[568,150,568,350];
    }
  }
  if(look==='author'){
    if(book){rect(697,133,439,432,tint,3);artBox=[730,150,373,400];textBox=[64,160,560,365];}
    if (book && variant === 'b') {
      rect(697, 133, 439, 432, '#e5e7ec');
      rect(705, 141, 423, 416, '#fff');
      artBox = [727, 145, 379, 408];
    }
    rect(64,125,1072,1,accent);rect(64,586,1072,1,accent);
  }
  if (look === 'storybook' && book) {
    const stock = '#fbf8f0';
    const paintSheet = (outline, amount) => {
      const path = new Path2D(outline);
      c.save();
      c.fillStyle = stock;
      c.fill(path);
      c.globalAlpha = 0.08;
      c.fillStyle = tint;
      c.fill(path);
      c.globalAlpha = amount;
      c.fillStyle = accent;
      c.fill(path);
      c.restore();
    };
    if (variant === 'b') {
      paintSheet('M657 158H1135V550H657Z', 0.03);
      for (let y = 162; y < 550; y += 6) {
        for (let x = 1100; x < 1136; x += 6) rect(x, y, 2, 2, '#66483d21', 1);
      }
      rect(1112, 179, 13, 1, '#66483d77');
      rect(1118, 173, 1, 13, '#66483d77');
      rect(650, 153, 443, 386, '#ded6ce');
      paintSheet('M651 154H1092V538H651Z', 0.03);
      rect(64, 585, 1072, 1, '#ded6ce');
    } else if (variant === 'c') {
      paintSheet('M700 235H1081V522H657V283H700Z', 0.08);
      paintSheet('M798 177H1128V454H1063V503H681V259H798Z', 0.16);
      paintSheet('M64 586H192V589H64Z', 0.16);
    } else {
      paintSheet('M691 156 L1136 185 L1109 564 L663 538Z', 0.28);
      paintSheet('M641 180 L1055 148 L1095 183 L1120 518 L665 550Z', 0.15);
      paintSheet('M1055 148 L1095 183 L1058 186Z', 0.28);
    }
    rect(64, 588, 1072, 1, '#e8e2d8');
    artBox = [651, 151, 462, 406];
    textBox = [64, 151, 512, 380];
  }
  // Trim transparent canvas margins, never crop the actual book or its shadow.
  if(book){
  const temp=document.createElement('canvas'),ratio=Math.min(1,2048/Math.max(book.width,book.height));
  temp.width=Math.round(book.width*ratio);temp.height=Math.round(book.height*ratio);
  const tc=temp.getContext('2d',{willReadFrequently:true});tc.drawImage(book,0,0,temp.width,temp.height);
  const pixels=tc.getImageData(0,0,temp.width,temp.height).data;
  let x0=temp.width,y0=temp.height,x1=0,y1=0;
  for(let y=0;y<temp.height;y++)for(let x=0;x<temp.width;x++)if(pixels[(y*temp.width+x)*4+3]>0){x0=Math.min(x0,x);y0=Math.min(y0,y);x1=Math.max(x1,x);y1=Math.max(y1,y);}
  if(x1<=x0||y1<=y0)throw Error('The book artwork is empty. Choose another image.');
  const sw=x1-x0+1,sh=y1-y0+1,[ax,ay,aw,ah]=artBox,scale=Math.min(aw/sw,ah/sh);
  c.drawImage(temp,x0,y0,sw,sh,ax+(aw-sw*scale)/2,ay+(ah-sh*scale)/2,sw*scale,sh*scale);
  } else { rect(0,0,1200,630,bg);textBox=[64,168,1072,380]; }
  if (brand) {
    if (night) rect(54,28,152,86,'#f6f2ec',12);
    c.drawImage(brand,64,38,128,128*brand.height/brand.width);
  }
  const [tx,ty,tw,th]=textBox;
  // Use actual glyph bounds, not font-size boxes: Khmer marks extend beyond
  // Latin metrics. Center the complete title/subtitle group beside the book.
  const bounds=(lines,size)=>({ascent:Math.max(size*.5,...lines.map(s=>c.measureText(s).actualBoundingBoxAscent)),descent:Math.max(0,...lines.map(s=>c.measureText(s).actualBoundingBoxDescent))});
  c.font='400 25px Content, sans-serif';
  const allSub=wrapText(c,plain(subtitle),tw),sub=allSub.slice(0,2);
  if(allSub.length>2){
    const clusters=[...new Intl.Segmenter('km',{granularity:'grapheme'}).segment(sub[1])].map(s=>s.segment);
    while(clusters.length&&c.measureText(clusters.join('')+'…').width>tw)clusters.pop();
    sub[1]=clusters.join('')+'…';
  }
  const sm=bounds(sub,25),subHeight=sub.length?sm.ascent+sm.descent+(sub.length-1)*43:0,gap=sub.length?24:0;
  let size=look==='editorial'?76:68,lines,tm,titleHeight;
  do{
    c.font=`400 ${size}px Bayon, sans-serif`;lines=wrapText(c,String(title||''),tw);tm=bounds(lines,size);
    titleHeight=tm.ascent+tm.descent+Math.max(0,lines.length-1)*size*1.55;
    if(titleHeight+gap+subHeight<=th||size<=16)break;size-=2;
  }while(true);
  const top=ty+(th-titleHeight-gap-subHeight)/2;
  c.fillStyle=ink;lines.forEach((line,i)=>c.fillText(line,tx,top+tm.ascent+i*size*1.55));
  c.font='400 25px Content, sans-serif';c.fillStyle=muted;
  sub.forEach((line,i)=>c.fillText(line,tx,top+titleHeight+gap+sm.ascent+i*43));
  let host=landingBase ? new URL(landingBase).host : landingDomain;try{const u=new URL(address);if(isLandingHost(u.hostname))host=u.hostname;}catch{}
  c.font='400 22px sans-serif';c.fillStyle=night?'#c9bfb5':'#57534e';
  c.textAlign='right';c.fillText(host,1136,82);c.textAlign='left';
  return {blob:await new Promise(resolve=>canvas.toBlob(resolve,'image/png')),dataURL:canvas.toDataURL('image/png'),width:1200,height:630};
}

async function uploadSocialImage(blob,slug) {
  const form=new FormData();form.append('file',blob,`${slug}-social.png`);form.append('purpose','image');
  const r=await fetch('/ghost/api/admin/images/upload/',{method:'POST',credentials:'same-origin',headers:{'Accept-Version':'v6.0','X-Requested-With':'XMLHttpRequest'},body:form});
  const result=await r.json().catch(()=>({}));if(!r.ok)throw Error(result.errors?.[0]?.message||'Image upload failed. Try again.');
  return result.images[0].url;
}
export async function createSocialFields(page) {
  const rendered=await renderSocialImage(shareInput({...page,canonical_url:page.canonical_url||landingURL(page.slug)}));
  const src=await uploadSocialImage(rendered.blob,page.slug);
  return imageFields(page,src);
}
function imageFields(page,src) {
  const fields={og_image:src,twitter_image:src};
  // Signup templates display feature_image as their actual page artwork.
  if(!['custom-event-landing','custom-contest-landing'].includes(page.custom_template))
    Object.assign(fields,{feature_image:src,feature_image_alt:page.title});
  return fields;
}

export async function openSocialImage(page,api) {
  const style=document.createElement('link');style.rel='stylesheet';style.href=prefix+'look-preview.css';
  await new Promise((resolve,reject)=>{style.onload=resolve;style.onerror=()=>{style.remove();reject(Error('Preview styles could not be loaded. Try again.'));};document.head.append(style);});
  const dialog=document.createElement('dialog');dialog.className='plp-look-preview';
  dialog.setAttribute('aria-labelledby','plp-social-title');
  const header=document.createElement('header'),copy=document.createElement('div'),title=document.createElement('h2'),note=document.createElement('p');
  title.id='plp-social-title';title.textContent='Social share image';note.textContent='Uses this saved page’s style and artwork. Updates Facebook and X images, plus the featured image on book pages. Event and contest artwork stays in place.';copy.append(title,note);
  const close=document.createElement('button');close.type='button';close.textContent='Close';close.onclick=()=>dialog.close();header.append(copy,close);
  const body=document.createElement('div');body.className='plp-look-preview-body';
  const status=document.createElement('p');status.role='status';status.className='plp-social-status';status.textContent='Preparing image…';
  const preview=document.createElement('img');preview.alt=`Social preview for ${page.title}`;preview.hidden=true;
  const actions=document.createElement('div');actions.className='plp-social-actions';
  const apply=document.createElement('button');apply.type='button';apply.textContent='Use this image';apply.disabled=true;
  const download=document.createElement('a');download.textContent='Download PNG';download.hidden=true;download.download=`${page.slug}-social.png`;
  actions.append(download,apply);body.append(status,preview,actions);dialog.append(header,body);document.body.append(dialog);
  dialog.onclose=()=>{style.remove();dialog.remove();};dialog.showModal();close.focus();
  try{
    const rendered=await renderSocialImage(shareInput(page));if(!dialog.open)return;
    preview.src=rendered.dataURL;preview.hidden=false;download.href=rendered.dataURL;download.hidden=false;
    status.textContent='1200 × 630 · Review the image before applying it.';apply.disabled=false;
    apply.onclick=async()=>{
      apply.disabled=true;delete status.dataset.state;status.textContent='Saving image…';
      try{
        const src=await uploadSocialImage(rendered.blob,page.slug);
        // The original updated_at is intentional: staff edits after opening the
        // preview cause Ghost's conflict response instead of being overwritten.
        await api(`/ghost/api/admin/pages/${page.id}/`,{method:'PUT',body:JSON.stringify({pages:[{updated_at:page.updated_at,...imageFields(page,src)}]})});
        status.textContent='Saved. Existing social posts may keep a cached preview.';apply.textContent='Image saved';
      }catch(e){status.dataset.state='error';status.textContent=e.status===409?'This page changed. Close this preview and reopen it before applying.':e.message;if(e.status!==409)apply.disabled=false;}
    };
  }catch(e){status.dataset.state='error';status.textContent=e.message;}
}
