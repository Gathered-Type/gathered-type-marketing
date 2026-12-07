import {paragraph, button, document as lexical} from './cards.mjs';
import {createBookMedia} from './book-media.mjs';

const privateStudio = false;
const landingDomain = globalThis.marketingBrand?.landingDomain || "publication.example";
const landingBase = globalThis.marketingBrand?.landingBase;
const landingURL = (slug) => landingBase ? `${landingBase}/${slug}/` : `https://${slug}.${landingDomain}/`;
const prefix = '/ghost/gathered-type/landing/';
const admin = '/ghost/api/admin/';
export async function api(path, options = {}) {
  let response;
  try {
    response = await fetch(path, {credentials:'same-origin', cache:'no-store', ...options,
      headers:{'Accept-Version':'v6.0','Content-Type':'application/json',...options.headers}});
  } catch { throw Error('Could not connect. Check your internet connection, then try again. Keep this window open to keep your work.'); }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Error(data.errors?.[0]?.message || data.error || 'Could not complete this step. Please try again.');
  return data;
}
const defaultSignupLanguages = {en:{name:'English'}};
export async function signupLanguages() {
  if (privateStudio) return defaultSignupLanguages;
  try {
    const packs = await api('/_gathered-type/form-languages.json');
    return packs.en ? packs : defaultSignupLanguages;
  } catch { return defaultSignupLanguages; }
}
export function signupLanguageOptions(packs, current) {
  const entries = Object.entries(packs).map(([code, pack]) => [code, pack.name]);
  if (current && !Object.hasOwn(packs, current)) entries.push([current, current]);
  return entries;
}
export function wallTime(value, timezone) {
  const parts = value.match(/^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)$/);
  if (!parts) throw Error('Choose a date and time for each field.');
  const target = Date.UTC(...[+parts[1],+parts[2]-1,+parts[3],+parts[4],+parts[5]]);
  const fmt = new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const local = epoch => {
    const p = Object.fromEntries(fmt.formatToParts(epoch).map(x=>[x.type,x.value]));
    return Date.UTC(+p.year,+p.month-1,+p.day,+p.hour,+p.minute);
  };
  let candidate = target;
  for (let i=0;i<4;i++) candidate += target-local(candidate);
  const matches = [candidate-3600000,candidate,candidate+3600000].filter(x=>local(x)===target);
  if (matches.length!==1) throw Error('That time is skipped or repeated by a daylight-saving change. Choose another time, or use UTC.');
  return candidate/1000;
}
export function validateURL(value, required = false) {
  if (!value && !required) return '';
  try { const u=new URL(value); if(!['https:','http:'].includes(u.protocol)||u.username||u.password) throw Error(); return u.href; }
  catch { throw Error('Enter a complete website address, starting with https://.'); }
}
export function signupDocument(kind, state, slug, config) {
  // All authored content remains native editable cards. The template owns the
  // form, dates and rules, so staff never need to edit embedded code.
  const children = state.description.split(/\n\s*\n/).filter(Boolean).map(paragraph);
  return lexical(children);
}
const h = (tag, props={}, ...children) => {
  const node=window.document.createElement(tag);
  if(['input','select','textarea'].includes(tag))node.classList.add('input');
  if(tag==='button'){node.classList.add('btn');node.dataset.variant='outline';}
  for(const [key,value] of Object.entries(props)) {
    if(key==='text') node.textContent=value;
    else if(key.startsWith('on')) node.addEventListener(key.slice(2),value);
    else if(key==='className')node.className+=' '+value;
    else if(key in node) node[key]=value;
    else node.setAttribute(key,value);
  }
  node.append(...children.filter(x=>x!==null&&x!==undefined)); return node;
};
const json = data => ({method:'POST',body:JSON.stringify(data)});
const labels = {newsletter:'Write a newsletter',event:'Create an event',contest:'Create a contest'};
const readData = blob => new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=reject;r.readAsDataURL(blob);});
async function upload(blob,name) {
  const body = new FormData();body.append('file',blob,name);body.append('purpose','image');
  const r=await fetch(admin+'images/upload/',{method:'POST',body,credentials:'same-origin',headers:{'Accept-Version':'v6.0'}});
  const data=await r.json();if(!r.ok) throw Error(data.errors?.[0]?.message||'Image upload failed. Try again.');return data.images[0].url;
}
async function png(blob) {
  if (/^image\/(png|jpeg)$/.test(blob.type)) return blob;
  const img=await createImageBitmap(blob),canvas=window.document.createElement('canvas');
  canvas.width=img.width;canvas.height=img.height;canvas.getContext('2d').drawImage(img,0,0);img.close();
  const result=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
  if(!result)throw Error('The image could not be prepared for email. Try another cover.');return result;
}
function newState() {
  return {id:crypto.randomUUID(),step:0,title:'',description:'',subject:'',message:'',book:false,bookTitle:'',author:'',
    cover:null,images:{},selected:'cover',cta:'',url:'',timezone:'UTC',language:'en',location:'',
    starts:'',ends:'',opens:'',closes:'',capacity:'',rulesUrl:'',slug:'',pageImage:null,page:null,config:null};
}
export function openCampaign(kind) {
  if (!labels[kind]) return;
  window.document.querySelector('dialog.plm-wizard[open]')?.focus();
  if(window.document.querySelector('dialog.plm-wizard[open]'))return;
  const key='gathered-type-campaign-'+kind+'-v1';
  let state;try{state={...newState(),...JSON.parse(localStorage.getItem(key)||'null')};}catch{state=newState();}
  let languages=defaultSignupLanguages;
  let busy=false, job=0, imageBusy=false, pageImageBusy=false, renderedStep=-1, saveFailed=false, completed=false;
  const saved=h('p',{className:'plm-saved',role:'status'});
  const setSaveMessage=message=>{if(saved.textContent!==message)saved.textContent=message;};
  const save=()=>{
    try{localStorage.setItem(key,JSON.stringify(state));saveFailed=false;setSaveMessage('Progress saved in this browser. You can close and continue here later.');}
    catch{saveFailed=true;setSaveMessage('Progress could not be saved in this browser. Keep this window open until you save your draft.');}
    saved.dataset.error=String(saveFailed);
  };
  const canClose=()=>!busy&&(!saveFailed||completed||window.confirm('Your latest changes are not saved. Close and lose these changes?'));
  const dialog=h('dialog',{className:'plm-wizard','aria-labelledby':'plm-wizard-title'});
  const title=h('h1',{id:'plm-wizard-title',text:labels[kind]});
  const close=h('button',{type:'button',className:'plm-close',text:'Close',onclick:()=>{if(canClose())dialog.close();}});
  const header=h('header',{},title,close);
  const steps=kind==='newsletter'?['Message', 'Book image', 'Review']:kind==='event'?['Event details','Signups','Review']:['Contest details','Entry rules','Review'];
  const stepbar=h('ol',{className:'plm-steps','aria-label':'Progress'});
  const main=h('fieldset',{className:'plm-fields','aria-label':'Draft details'}), preview=h('aside',{className:'plm-preview','aria-label':'Preview'});
  const status=h('p',{className:'plm-status',role:'status',tabIndex:-1});
  const back=h('button',{type:'button',text:'Back',onclick:()=>{state.step--;render();}});
  const next=h('button',{type:'submit',className:'plm-primary',text:'Continue'});
  const form=h('form',{onsubmit:async e=>{e.preventDefault();if(busy)return;status.textContent='';try{validateStep();if(state.step<2){state.step++;render();}else await finish();}catch(error){status.textContent=error.message;status.focus();}}},
    h('div',{className:'plm-body'},main,preview),status,h('footer',{},back,next));
  let resetDecision=null;
  const clearReset=()=>{resetDecision?.remove();resetDecision=null;reset.hidden=false;};
  const reset=h('button',{type:'button',className:'plm-text-button',text:'Start a new draft',onclick:()=>{
    if(busy||resetDecision)return;
    reset.hidden=true;
    const keep=h('button',{type:'button',text:'Keep editing',onclick:()=>{clearReset();reset.focus();}});
    const discard=h('button',{type:'button',text:'Clear details and start again',onclick:()=>{job++;imageBusy=false;pageImageBusy=false;next.disabled=false;clearReset();state=newState();renderedStep=-1;save();render();}});
    resetDecision=h('div',{className:'plm-reset-decision',role:'alert'},h('p',{text:'Start over with an empty draft? The details in this wizard will be cleared. Saved page and email drafts will stay in Drafts.'}),h('div',{},keep,discard));
    reset.after(resetDecision);keep.focus();
  }});
  dialog.append(header,stepbar,saved,reset,form);window.document.body.append(dialog);
  const beforeLeave=e=>{if(!completed&&(saveFailed||busy)){e.preventDefault();e.returnValue='';}};
  window.addEventListener('beforeunload',beforeLeave);
  dialog.addEventListener('cancel',e=>{if(!canClose())e.preventDefault();});
  dialog.addEventListener('close',()=>{job++;if(!completed)save();window.removeEventListener('beforeunload',beforeLeave);dialog.remove();},{once:true});
  function field(label,key,{type='text',required=false,hint='',options=null}={}) {
    const id='plm-'+key;
    const input=options?h('select',{id},...options.map(([value,label])=>h('option',{value,text:label}))):h(type==='textarea'?'textarea':'input',{id,...(type==='textarea'?{}:{type})});
    input.value=state[key]??'';input.required=required;
    input.name=key;
    if(['url','slug','rulesUrl'].includes(key)){input.autocapitalize='off';input.spellcheck=false;input.autocomplete='off';}
    if(type==='number'){input.min='1';input.max='100000';input.step='1';}
    if(!options)input.maxLength=type==='textarea'?20000: key==='title'||key==='subject'?191:1000;
    input.addEventListener('input',()=>{state[key]=key==='book'?input.value==='true':input.value;save();renderPreview();});
    const wrap=h('div',{className:'plm-field'},h('label',{htmlFor:id,text:label}),input);
    if(hint){const help=h('small',{id:id+'-help',text:hint});wrap.append(help);input.setAttribute('aria-describedby',help.id);}
    main.append(wrap);return input;
  }
  function note(text){main.append(h('p',{className:'plm-help',text}));}
  function validateStep() {
    if(pageImageBusy)throw Error('Wait for the page image to finish uploading.');
    if(state.page)return;
    if(kind==='newsletter'){
      if(!state.subject.trim()||!state.message.trim())throw Error('Add an email subject and a message before continuing.');
      if(state.url)validateURL(state.url,true);
      if(Boolean(state.cta.trim())!==Boolean(state.url.trim()))throw Error('Add both the button text and its website address, or leave both blank.');
      if(imageBusy)throw Error('Wait for the book image to finish uploading or being created.');
    }else{
      if(!state.title.trim()||!state.description.trim())throw Error('Add a title and a description before continuing.');
      if(state.step===0&&kind==='event'){
        if(!state.location.trim())throw Error('Add the venue or online meeting address.');
        if(wallTime(state.ends,state.timezone)<=wallTime(state.starts,state.timezone))throw Error('The event must end after it starts.');
      }
      if(state.step===1){
        if(!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(state.slug)||state.slug.length>63)throw Error('Choose an English page address using lowercase letters, numbers and hyphens.');
        if(kind==='contest'){validateURL(state.rulesUrl,true);if(!state.rulesUrl.startsWith('https://'))throw Error('Use an https:// address for the contest rules.');}
        configFor();
      }
    }
  }
  function configFor(){
    if(kind==='contest'){
      const startsAt=wallTime(state.opens,state.timezone),endsAt=wallTime(state.closes,state.timezone);
      if(endsAt<=startsAt)throw Error('The entry closing time must be after the opening time.');
      return {slug:state.slug,title:state.title,rulesUrl:state.rulesUrl,startsAt,endsAt,timezone:state.timezone,language:state.language,enabled:true,version:0};
    }
    const startsAt=wallTime(state.starts,state.timezone),endsAt=wallTime(state.ends,state.timezone),
      opensAt=wallTime(state.opens,state.timezone),closesAt=wallTime(state.closes,state.timezone),capacity=Number(state.capacity||0);
    if(!(opensAt<closesAt&&closesAt<=endsAt&&startsAt<endsAt))throw Error('Check the dates. Registration must close after it opens and by the end of the event.');
    if(!Number.isInteger(capacity)||capacity<0||capacity>100000)throw Error('Enter a number of places from 1 to 100000, or leave it blank for unlimited places.');
    return {slug:state.slug,title:state.title,startsAt,endsAt,opensAt,closesAt,capacity,timezone:state.timezone,language:state.language,location:state.location,enabled:true,version:0};
  }
  function timezone(){
    const zones=new Set(['UTC', Intl.DateTimeFormat().resolvedOptions().timeZone,
      ...(Intl.supportedValuesOf?.('timeZone') ?? [])]);
    field('Times shown in','timezone',{options:[...zones].map(zone=>[zone,zone])});
  }
  function render(){
    const stepChanged=renderedStep!==state.step;renderedStep=state.step;
    save();main.replaceChildren();status.textContent='';
    stepbar.replaceChildren(...steps.map((label,i)=>h('li',{'aria-current':i===state.step?'step':'false',text:`${i+1}. ${label}`})));
    back.hidden=state.step===0;next.textContent=state.step===2?(kind==='newsletter'?'Save draft & choose recipients':'Save draft & review page'):'Continue';
    const stepHeading=h('h2',{tabIndex:-1,text:steps[state.step]});main.append(stepHeading);
    if(state.page){
      note('Your draft is saved. Continue in the editor to review it.');
      main.append(h('button',{type:'button',className:'plm-primary',text:'Open saved draft',onclick:openEditor}));next.hidden=true;back.hidden=true;
      if(kind!=='newsletter'&&!state.config){note('The page draft is saved, but its signup settings still need to be saved.');next.hidden=false;next.textContent='Retry signup settings';}
      renderPreview();return;
    }
    next.hidden=false;
    if(kind==='newsletter'){
      if(state.step===0){
        field('What are you writing?','book',{options:[['false','A general newsletter'],['true','A book announcement']]}).value=String(state.book);
        const type=main.querySelector('#plm-book');type.onchange=()=>{state.book=type.value==='true';save();renderPreview();};
        field('Email subject','subject',{required:true,hint:'The subject people will see in their inbox.'});
        field('Message','message',{type:'textarea',required:true,hint:'Write in Khmer or English. Use a blank line to start a new paragraph.'});
        field('Button text (optional)','cta');field('Button website address (optional)','url',{type:'url'});
      }else if(state.step===1){
        if(state.book){
          note('Upload a front cover, or choose an existing book. You can use the cover as it is, or make images of the printed book and tablet.');
          const library=h('select',{'aria-label':'Use an existing book'},h('option',{value:'',text:'Choose an existing book, or upload a new cover'}));main.append(library);
          api(prefix+'library.json').then(data=>{if(!library.isConnected)return;for(const [i,book] of data.books.entries())library.append(h('option',{value:String(i),text:book.title}));library.onchange=async()=>{const b=data.books[Number(library.value)];if(library.value===''||!b)return;job++;imageBusy=false;state.bookTitle=b.title;state.author=b.author;state.cover={src:b.cover};state.images={};state.selected='cover';save();render();};}).catch(()=>{});
          field('Book title','bookTitle');field('Author','author');
          const file=h('input',{id:'plm-cover',type:'file',accept:'image/png,image/jpeg,image/webp'});
          file.onchange=()=>chooseCover(file.files?.[0]);
          main.append(h('div',{className:'plm-field'},h('label',{htmlFor:file.id,text:'Front cover'}),file));
          if(state.cover){
            const make=h('button',{type:'button',text:imageBusy?'Preparing book images…':'Make book images',disabled:imageBusy,onclick:makeImages});main.append(make);
            const choices=h('div',{className:'plm-image-choices'});
            for(const [name,image] of [['cover',state.cover],...Object.entries(state.images)]){
              const choice=h('button',{type:'button','aria-pressed':state.selected===name,onclick:()=>{state.selected=name;render();}},h('img',{src:image.src,alt:name==='cover'?'Flat book cover':`Book mockup: ${name}`}),h('span',{text:name==='cover'?'Flat cover':name==='hero'?'Printed book':name==='tablet'?'PDF on tablet':'Book stack'}));choices.append(choice);
            }main.append(choices);
          }
        }else note('This newsletter will use your message and optional button. Choose Review to check the email.');
      }else{
        note('Check the email preview. Next, choose who will receive it. Saving this draft does not send an email.');
        const lists=h('p',{className:'plm-help',text:'Loading your newsletters…'});main.append(lists);
        api(admin+'newsletters/').then(data=>{lists.textContent='Available newsletters: '+data.newsletters.filter(x=>x.status==='active').map(x=>x.name).join(', ');}).catch(()=>{lists.textContent='Choose your newsletter in the final send review.';});
      }
    }else if(state.step===0){
      field(kind==='event'?'Event title':'Contest title','title',{required:true});field('Description','description',{type:'textarea',required:true});
      const image=h('input',{id:'plm-page-image',type:'file',accept:'image/png,image/jpeg,image/webp'});
      image.onchange=()=>choosePageImage(image.files?.[0]);
      const imageField=h('div',{className:'plm-field'},h('label',{htmlFor:image.id,text:'Page image (optional)'}),image,h('small',{text:'Add a photo, flyer or prize image. You can change it later with Add feature image in the page editor.'}));
      if(state.pageImage)imageField.append(h('img',{className:'plm-page-image',src:state.pageImage.src,alt:'Selected page image'}),h('button',{type:'button',text:'Remove image',onclick:()=>{job++;pageImageBusy=false;next.disabled=false;state.pageImage=null;save();render();}}));main.append(imageField);
      if(kind==='event'){timezone();field('Event starts','starts',{type:'datetime-local',required:true});field('Event ends','ends',{type:'datetime-local',required:true});field('Venue or online meeting address','location',{required:true});}
    }else if(state.step===1){
      if(kind==='contest')timezone();
      else note(`Registration times below use ${state.timezone}.`);
      field(kind==='event'?'Registration opens':'Entries open','opens',{type:'datetime-local',required:true});field(kind==='event'?'Registration closes':'Entries close','closes',{type:'datetime-local',required:true});
      if(kind==='event'){field('Number of places (optional)','capacity',{type:'number',hint:'Leave blank for unlimited places. Each signup reserves one place.'});note('Anyone with the link can sign up. Existing contacts are matched by email or phone. This does not subscribe them to newsletters.');}
      else{field('Contest rules address','rulesUrl',{type:'url',required:true,hint:'Publish the eligibility, prize, dates and selection rules first. Entrants must accept these rules.'});note('Each phone number can enter once. Name and phone are required; email is optional.');}
      field('Form language','language',{options:signupLanguageOptions(languages,state.language)});
      const slug=field('English page address','slug',{required:true,hint:'Use lowercase English letters, numbers and hyphens. Example: reading-evening'});
      slug.maxLength=63;
      const address=h('p',{className:'plm-address'});
      const updateAddress=()=>{address.textContent=`Page address: ${landingURL(state.slug||'your-name')}`;};
      slug.addEventListener('input',updateAddress);updateAddress();main.append(address);
    }else{
      note('The page and signup settings will be saved as a draft. In the editor, change the title, text or image normally. Use Edit signup details for dates, rules and registration settings. Preview the page, then publish it when ready.');
      main.append(h('p',{text:`Page address: ${landingURL(state.slug)}`}));
      note(kind==='event'?'Download the attendee list or pause registration from Manage signups on the dashboard.':'Download entries or pause the contest from Manage signups on the dashboard.');
    }
    renderPreview();
    if(stepChanged){stepHeading.focus({preventScroll:true});dialog.scrollTop=0;requestAnimationFrame(()=>{dialog.scrollTop=0;});}
  }
  function renderPreview(){
    preview.replaceChildren(h('h2',{text:kind==='newsletter'?'Email preview':'Page preview'}));
    const content=h('div',{className:'plm-preview-content'});
    content.append(h('h3',{text:(kind==='newsletter'?state.subject:state.title)||'Your title'}));
    if(kind!=='newsletter'&&state.pageImage)content.append(h('img',{className:'plm-page-image',src:state.pageImage.src,alt:'Page image'}));
    if(kind==='newsletter'&&state.book){const image=state.selected==='cover'?state.cover:state.images[state.selected];if(image)content.append(h('img',{className:'plm-email-image',src:image.src,alt:state.bookTitle||'Book image'}));}
    for(const value of (kind==='newsletter'?state.message:state.description).split(/\n\s*\n/).filter(Boolean))content.append(h('p',{text:value}));
    if(kind==='newsletter'&&state.cta)content.append(h('span',{className:'plm-preview-button',text:state.cta}));
    if(kind!=='newsletter'){
      if(kind==='event'){
        content.append(h('p',{text:state.location}));
        if(state.starts && privateStudio){
          content.append(h('p',{text:`${state.starts.replace('T',' ')} (${state.timezone})`}));
        } else if(state.starts){
          try{
            const formatted = new Intl.DateTimeFormat(state.language,{dateStyle:'long',timeStyle:'short',timeZone:state.timezone})
              .format(wallTime(state.starts,state.timezone)*1000);
            content.append(h('p',{lang:state.language,text:`${formatted} (${state.timezone})`}));
          }catch{/* Incomplete or invalid input is handled by step validation. */}
        }
      }
      if (privateStudio) {
        content.append(h('p',{className:'plm-preview-form',text:state.language==='km'?'ឈ្មោះ · អ៊ីមែល · លេខទូរស័ព្ទ':kind==='event'?'Name · Email or phone':'Name · Phone · Email (optional)'}));
        content.append(h('span',{className:'plm-preview-button',text:state.language==='km'?(kind==='event'?'ចុះឈ្មោះចូលរួមកម្មវិធី':'ចូលរួមការប្រកួត'):(kind==='event'?'Sign up for this event':'Enter contest')}));
      } else {
        const pack=languages[state.language];
        const copy=pack?.form;
        const formPreview=h('div',{lang:state.language,dir:pack?.direction||'auto'});
        if(copy){
          const fields=kind==='event'?[copy.name,copy.byEmail,copy.byPhone]:[copy.name,copy.phone,copy.optionalEmail];
          formPreview.append(h('p',{className:'plm-preview-form',text:fields.join(' · ')}));
          formPreview.append(h('span',{className:'plm-preview-button',text:kind==='event'?copy.submitEvent:copy.submitContest}));
        } else {
          formPreview.append(h('p',{className:'plm-preview-form',lang:'en',text:'The published page will show the signup form.'}));
        }
        content.append(formPreview);
      }
    }
    preview.append(content);
  }
  async function chooseCover(file){
    if(!file)return;imageBusy=true;status.textContent='Uploading the cover…';const myJob=++job;
    try{
      if(!/^image\/(png|jpeg|webp)$/.test(file.type)||file.size>15*1024*1024)throw Error('Use a JPG, PNG or WebP cover under 15 MB.');
      const image=await createImageBitmap(file),size=[image.width,image.height];image.close();
      if(size[1]<800||size[0]>size[1]*1.05)throw Error('Use the portrait front cover, at least 800 pixels tall.');
      const blob=await png(file),src=await upload(blob,'newsletter-cover.'+(blob.type==='image/jpeg'?'jpg':'png'));
      if(myJob!==job)return;state.cover={src,size};state.images={};state.selected='cover';save();render();
    }catch(error){if(myJob===job)status.textContent=error.message;}
    finally{if(myJob===job){imageBusy=false;const message=status.textContent;render();status.textContent=message;}}
  }
  async function choosePageImage(file){
    if(!file)return;status.textContent='Uploading the page image…';pageImageBusy=true;next.disabled=true;const myJob=++job;
    try{
      if(!/^image\/(png|jpeg|webp)$/.test(file.type)||file.size>15*1024*1024)throw Error('Use a JPG, PNG or WebP image under 15 MB.');
      const src=await upload(file,'signup-page.'+file.name.split('.').pop());
      if(myJob===job){state.pageImage={src};save();render();}
    }catch(error){if(myJob===job)status.textContent=error.message;}
    finally{if(myJob===job){pageImageBusy=false;next.disabled=false;}}
  }
  async function makeImages(){
    if(imageBusy||!state.cover)return;imageBusy=true;const myJob=++job;render();status.textContent='Making book images… this takes about half a minute.';
    try{
      const cover=await readData(await(await fetch(state.cover.src)).blob());
      const result=await createBookMedia({cover,title:state.bookTitle,author:state.author,scenes:['hero','tablet','stack'],format:'png',fileBase:'newsletter-book',
        request:data=>api(prefix+'mockups',json(data)),upload,current:()=>myJob===job&&dialog.isConnected,
        progress:p=>{status.textContent=`Saving book images (${p.done} of ${p.total})…`;}});
      if(result&&myJob===job){state.images=result.images;state.selected='hero';save();}
    }catch(error){if(myJob===job)status.textContent=error.message+' You can use the flat cover.';}
    finally{if(myJob===job){imageBusy=false;const message=status.textContent;render();if(!Object.keys(state.images).length)status.textContent=message;}}
  }
  function openEditor(){
    if(!state.page)return;
    if(kind==='newsletter')try{sessionStorage.setItem('gathered-type-email-review-'+state.page.id,'1');}catch{}
    location.hash=`/editor/${kind==='newsletter'?'post':'page'}/${state.page.id}`;
    completed=true;dialog.close();try{localStorage.removeItem(key);}catch{}
  }
  async function finish(){
    busy=true;main.disabled=true;next.disabled=true;back.disabled=true;close.disabled=true;reset.disabled=true;status.textContent='Saving your draft…';
    try{
      const collection=kind==='newsletter'?'posts':'pages',slug=kind==='newsletter'?'newsletter-'+state.id:state.slug;
      const marker='#gathered-type-workflow-'+state.id;
      if(!state.page){
        // Recover a successful POST whose response was lost, without adopting
        // or replacing someone else's page with the same address.
        const existing=await api(admin+collection+'/?filter='+encodeURIComponent(`slug:'${slug}'`)+'&formats=lexical&include=tags');
        state.page=existing[collection]?.find(page=>page.tags?.some(tag=>tag.name===marker))||null;
        if(!state.page){
          if(kind!=='newsletter'){
            const resource=kind==='event'?'events':'contests';
            const configs=await api(prefix+'campaigns/'+resource);
            if(configs[resource].some(item=>item.slug===slug))throw Error('That address is already used by saved signup settings. Choose a new page address, or open the existing item in Manage signups.');
            const available=await api(prefix+'availability?name='+encodeURIComponent(slug));
            if(!available.available)throw Error(available.message||'That page address is taken. Go back and choose another.');
          }
          const children=[];
          if(kind==='newsletter'){
            if(state.book){
              const image=state.selected==='cover'?state.cover:state.images[state.selected];
              if(image){
                const blob=await png(await(await fetch(image.src)).blob());
                const src=await upload(blob,'newsletter-image.'+(blob.type==='image/jpeg'?'jpg':'png'));
                children.push({type:'image',version:1,src,alt:state.bookTitle||'Book',caption:'',width:image.size?.[0]||900,height:image.size?.[1]||1200});
              }
            }
            children.push(...state.message.split(/\n\s*\n/).filter(Boolean).map(paragraph));
            if(state.cta&&state.url)children.push(button(state.cta,validateURL(state.url,true)));
          }
          const payload={title:kind==='newsletter'?state.subject:state.title,slug,status:'draft',
            lexical:kind==='newsletter'?lexical(children):signupDocument(kind,state,slug,configFor()),
            tags:[{name:marker},{name:'#gathered-type-'+kind}]};
          if(kind==='newsletter')payload.email_only=true;
          else{
            payload.custom_template=kind==='event'?'custom-event-landing':'custom-contest-landing';
            if(state.pageImage){payload.feature_image=state.pageImage.src;payload.feature_image_alt=state.title;}
            const {createSocialFields}=await import(prefix+'social-image.mjs');
            const social=await createSocialFields({...payload,custom_excerpt:state.description});
            payload.og_image=social.og_image;payload.twitter_image=social.twitter_image;
          }
          const result=await api(admin+collection+'/',json({[collection]:[payload]}));
          state.page=result[collection][0];save();
          if(kind!=='newsletter'&&state.page.slug!==slug)throw Error('The page address changed while saving. Review the saved draft before enabling signups.');
        }
      }
      if(kind!=='newsletter'&&!state.config){
        const resource=kind==='event'?'events':'contests',config=configFor();
        try{state.config=await api(prefix+'campaigns/'+resource,json(config));}
        catch(error){
          const records=await api(prefix+'campaigns/'+resource).catch(()=>null);
          const found=records?.[resource]?.find(x=>x.slug===config.slug);
          if(!found||found.version!==1||Object.entries(config).some(([k,v])=>k!=='version'&&found[k]!==v))throw error;
          state.config=found;
        }
        save();
      }
      openEditor();
    }finally{busy=false;main.disabled=false;next.disabled=false;back.disabled=false;close.disabled=false;reset.disabled=false;}
  }
  render();dialog.showModal();main.querySelector('h2')?.focus();
  if(!privateStudio && kind!=='newsletter')signupLanguages().then(packs=>{
    if(!dialog.open)return;
    languages=packs;
    const language=main.querySelector('#plm-language');
    if(language){
      language.replaceChildren(...signupLanguageOptions(packs,state.language).map(([value,name])=>h('option',{value,text:name})));
      language.value=state.language;
    }
    renderPreview();
  });
}
