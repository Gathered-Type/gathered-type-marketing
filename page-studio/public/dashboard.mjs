import {studioLanguage, studioLanguageSelect, t} from './studio-language.mjs';
import {api, openCampaign, signupLanguages, signupLanguageOptions, wallTime, validateURL} from './campaigns.mjs';
import {addBackupShortcut} from './database-backups.mjs';

const privateStudio = false;
const landingDomain = globalThis.marketingBrand?.landingDomain || "publication.example";
const landingBase = globalThis.marketingBrand?.landingBase;
const landingURL = (slug) => landingBase ? `${landingBase}/${slug}/` : `https://${slug}.${landingDomain}/`;
const prefix='/ghost/gathered-type/landing/', admin='/ghost/api/admin/';
const h=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(['input','select','textarea'].includes(tag))n.classList.add('input');if(text!==undefined)n.textContent=text;return n;};
const base=h('link');base.rel='stylesheet';base.href=prefix+'basecoat-forms.css';document.head.append(base);
const css=h('link');css.rel='stylesheet';css.href=prefix+'campaigns.css';document.head.append(css);
let scheduled=false, bookLoading=null;
const action=(label,run,cls='')=>{const b=h('button','btn '+cls,label);b.type='button';b.dataset.variant='outline';b.onclick=run;return b;};
function book(){
  if(window.gatheredTypeNewBook)return window.gatheredTypeNewBook();
  if(bookLoading)return;
  bookLoading=new Promise((resolve,reject)=>{const script=h('script');script.src=prefix+'wizard.js';script.onload=resolve;script.onerror=reject;document.head.append(script);});
  bookLoading.then(()=>{document.getElementById('plm-book-error')?.remove();window.gatheredTypeNewBook?.();}).catch(()=>{
    let message=document.getElementById('plm-book-error');
    if(!message){message=h('p','plm-home-error');message.id='plm-book-error';message.setAttribute('role','alert');document.getElementById('plm-home')?.append(message);}
    message.textContent=t('The book form could not load. Check your internet connection, then choose Create a book page again.');
  }).finally(()=>{bookLoading=null;});
}
function mount(){
  const overview=/^#\/(?:analytics\/?(?:\?.*)?)?$/.test(location.hash);
  const nativeTitle=document.querySelector('main [data-header="header-title"]');
  const nav=document.querySelector('a[href="#/analytics"],a[href="#/analytics/"]');
  if(nav){const label=nav.querySelector('[data-sidebar="menu-button-label"], [data-sidebar="label"],span:last-child');if(label && (label.textContent==='Analytics'||label.dataset.plmHomeLabel!==undefined)){
    label.dataset.plmHomeLabel='';label.lang=studioLanguage();
    if(label.textContent!==t('Home'))label.textContent=t('Home');
  }}
  if(!overview){document.getElementById('plm-home')?.remove();document.querySelector('.plm-reports-title')?.remove();return;}
  const header=nativeTitle?.closest('header');
  if(!header||!document.querySelector('a[href="#/pages"],a[href="#/pages/"]')||document.getElementById('plm-home'))return;
  const section=h('section','plm-home');section.id='plm-home';section.lang=studioLanguage();section.setAttribute('aria-labelledby','plm-home-title');
  const heading=h('h2','', t('What would you like to do?'));heading.id='plm-home-title';
  section.append(heading,h('p','plm-home-intro',t('Choose a task. Add the details, check the preview, then publish or send when you are ready.')));
  const rows=h('div','plm-actions');
  const actions=[
    [t('Write a newsletter'),t('Send an email to your subscribers. Announcing a book? Add a cover and make book images.'),()=>openCampaign('newsletter')],
    [t('Create a book page'),t('Add the cover, formats and book details. Choose a look and preview the finished page.'),book],
    [t('Create a contest'),t('Set the entry dates, add the rules and collect entries on a shareable page.'),()=>openCampaign('contest')],
    [t('Create an event'),t('Add the time and venue, set the number of places and collect signups from your contacts or new guests.'),()=>openCampaign('event')],
  ];
  for(const [title,description,run]of actions){
    const b=action('',run,'plm-action'),copy=h('span','plm-action-copy');copy.append(h('strong','',title),h('span','',description));
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
    const path=document.createElementNS(svg.namespaceURI,'path');path.setAttribute('d','M5 12h14m-6-6 6 6-6 6');path.setAttribute('fill','none');path.setAttribute('stroke','currentColor');path.setAttribute('stroke-width','1.7');path.setAttribute('stroke-linecap','round');path.setAttribute('stroke-linejoin','round');svg.append(path);b.append(copy,svg);rows.append(b);
  }
  section.append(rows);
  const shortcuts=h('div','plm-shortcuts');shortcuts.append(action(t('Manage signups'),manage),action(t('Continue a draft'),continueDrafts));section.append(shortcuts,studioLanguageSelect(()=>{
    section.remove();document.querySelector('.plm-reports-title')?.remove();
    mount();document.getElementById('plm-studio-language')?.focus();
  }));
  header.after(section);
  addBackupShortcut({shortcuts,prefix,h,t});
  nativeTitle.textContent=t('Home');nativeTitle.lang=studioLanguage();
  const reports=h('h2','plm-reports-title',t('Your results'));reports.lang=studioLanguage();section.after(reports);
}
async function continueDrafts(){
  if(document.getElementById('plm-drafts'))return;
  const dialog=h('dialog','plm-manage');dialog.id='plm-drafts';dialog.lang=studioLanguage();dialog.setAttribute('aria-labelledby','plm-drafts-title');
  const title=h('h1','',t('Continue a draft'));title.id='plm-drafts-title';const header=h('header');header.append(title,action(t('Close'),()=>dialog.close(),'plm-close'));
  const content=h('div','plm-manage-list'),status=h('p','plm-status',t('Loading your saved drafts…'));status.setAttribute('role','status');
  dialog.append(header,content,status);document.body.append(dialog);dialog.addEventListener('close',()=>dialog.remove(),{once:true});dialog.showModal();
  const row=(title,detail,run)=>{
    const node=h('div','plm-manage-row'),copy=h('div');copy.append(h('strong','',title),h('p','',detail));
    const resume=action(t('Continue'),run);resume.setAttribute('aria-label',t('Continue {title}',{title}));node.append(copy,resume);content.append(node);
  };
  for(const kind of ['newsletter','event','contest']){
    try{
      const state=JSON.parse(localStorage.getItem('gathered-type-campaign-'+kind+'-v1')||'null');
      const kindLabel=kind==='newsletter'?t('Newsletter'):kind==='event'?t('Event'):t('Contest');
      if(state&&(state.subject||state.title||state.description||state.message||state.cover))row(state.subject||state.title||t('Untitled {kind}',{kind:studioLanguage()==='en'?kind:kindLabel}),t('In progress on this browser · {kind}',{kind:kindLabel}),()=>{dialog.close();openCampaign(kind);});
    }catch{}
  }
  try{
    const state=JSON.parse(localStorage.getItem('gathered-type-new-book-v1')||'null');
    if(state?.book?.title&&!state.page?.published)row(state.book.title,t('Book wizard in progress on this browser'),()=>{dialog.close();book();});
  }catch{}
  const load=async(collection,pageNumber=1)=>{
    const data=await api(admin+collection+'/?filter=status:draft&limit=50&order=updated_at%20desc&page='+pageNumber+'&fields=id,title,updated_at,email_only,custom_template');
    for(const draft of data[collection]){
      const label=collection==='pages'?(draft.custom_template?.startsWith('custom-book')?t('Book page'):t('Page')):draft.email_only?t('Newsletter'):t('Post');
      const edited=draft.updated_at?new Intl.DateTimeFormat(studioLanguage(),{dateStyle:'medium'}).format(new Date(draft.updated_at)):'';
      row(draft.title||t('Untitled {kind}',{kind:label}),`${label}${edited?' · '+t('Edited {date}',{date:edited}):''}`,()=>{location.hash=`/editor/${collection==='pages'?'page':'post'}/${draft.id}`;dialog.close();});
    }
    if(data.meta?.pagination?.next){
      const more=action(t(collection==='pages'?'Load more page drafts':'Load more email & post drafts'),async()=>{more.disabled=true;try{await load(collection,data.meta.pagination.next);more.remove();}catch(error){status.textContent=error.message;more.disabled=false;}});content.append(more);
    }
  };
  const results=await Promise.allSettled([load('posts'),load('pages')]);
  status.textContent=results.filter(x=>x.status==='rejected').map(x=>x.reason.message).join(' ');
  if(!content.children.length&&!status.textContent)content.append(h('p','',t('No drafts yet. Choose a task on Home to start one.')));
}
async function manage({slug:onlySlug=''}={}){
  if(document.querySelector('dialog.plm-manage'))return;
  const dialog=h('dialog','plm-manage');dialog.lang=studioLanguage();dialog.setAttribute('aria-labelledby','plm-manage-title');
  const head=h('header'),title=h('h1','',onlySlug?t('Signup details'):t('Event & contest signups'));title.id='plm-manage-title';
  head.append(title,action(t('Close'),()=>dialog.close(),'plm-close'));const content=h('div','plm-manage-list'),status=h('p','plm-status',t('Loading your events and contests…'));status.setAttribute('role','status');
  dialog.append(head,content,status);document.body.append(dialog);dialog.addEventListener('close',()=>dialog.remove(),{once:true});dialog.showModal();
  try{
    const [events,contests,pages,languages]=await Promise.all([api(prefix+'campaigns/events'),api(prefix+'campaigns/contests'),api(admin+'pages/?limit=all&fields=id,uuid,title,slug,status,custom_template'),signupLanguages()]);
    status.textContent='';
    const bySlug=new Map(pages.pages.map(page=>[page.slug,page]));
    const items=[...events.events.map(x=>({...x,kind:'event'})),...contests.contests.map(x=>({...x,kind:'contest'}))].filter(x=>!onlySlug||x.slug===onlySlug);
    if(!items.length)content.append(h('p','',t('No events or contests yet. Create one from the dashboard to start collecting signups.')));
    for(let record of items){
      const page=bySlug.get(record.slug);if(page)record.title=page.title;
      const row=h('div','plm-manage-row'),info=h('div'),label=h('strong','',record.title),detail=h('p');
      const refresh=()=>{
        const now=Date.now()/1000,opens=record.kind==='event'?record.opensAt:record.startsAt,closes=record.kind==='event'?record.closesAt:record.endsAt;
        const phase=!page?t('Page missing'):page.status!=='published'?t('Draft · Publish to open signups'):!record.enabled?t('Signups paused'):now<opens?t('Signups not yet open'):now>=closes?t('Signups closed'):record.kind==='event'&&record.capacity&&record.registrations>=record.capacity?t('Full'):t('Signups open');
        detail.textContent=`${record.kind==='event'?t('Event'):t('Contest')} · ${record.registrations??record.entries??0} ${record.kind==='event'?t('signups'):t('entries')} · ${phase} · ${privateStudio ? record.slug + "." + landingDomain : landingURL(record.slug)}`;
      };refresh();info.append(label,detail);
      const controls=h('div','plm-manage-controls');
      const edit=action(t('Edit page'),async()=>{edit.disabled=true;try{const data=await api(admin+'pages/?filter='+encodeURIComponent(`slug:'${record.slug}'`));if(!data.pages.length)throw Error(t('The page is missing. The signup settings have been kept.'));location.hash='/editor/page/'+data.pages[0].id;dialog.close();}catch(e){status.textContent=e.message;}finally{edit.disabled=false;}});
      edit.disabled=!page;
      const preview=h('a','',page?.status==='published'?t('View page'):t('Preview page'));preview.href=page?.status==='published'?location.origin+'/'+record.slug+'/':location.origin+'/p/'+page?.uuid+'/';preview.target='_blank';preview.rel='noopener noreferrer';
      const pause=action(record.enabled?t('Pause signups'):t('Enable signups'),async()=>{pause.disabled=true;status.textContent=t('Saving…');try{const saved=await api(prefix+'campaigns/'+(record.kind==='event'?'events':'contests'),{method:'POST',body:JSON.stringify({...record,enabled:!record.enabled})});record={...saved,kind:record.kind};refresh();pause.textContent=record.enabled?t('Pause signups'):t('Enable signups');status.textContent=record.enabled?t('Signups enabled for the configured dates. The page must also be published.'):t('Signups paused.');}catch(e){status.textContent=e.message;}finally{pause.disabled=false;}});
      const download=action(t('Download list'),async()=>{download.disabled=true;status.textContent=t('Preparing the list…');try{await exportList(record);status.textContent=t('The list was downloaded.');}catch(e){status.textContent=e.message;}finally{download.disabled=false;}});
      controls.append(edit);if(page)controls.append(preview);controls.append(pause,download);row.append(info,controls);content.append(row);
      const settings=h('details','plm-signup-settings'),summary=h('summary','',t('Signup settings'));
      settings.append(summary);content.append(settings);
      settings.addEventListener('toggle',()=>{
        if(!settings.open)return;
        settings.querySelector('form')?.remove();
        const form=h('form'),zone=record.timezone||'UTC',fields={};
        form.append(h('p','plm-help',t('All times below are in {zone}.',{zone})));
        const date=value=>{
          const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(value*1000).map(x=>[x.type,x.value]));
          return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
        };
        const field=(label,key,type,value,options=null)=>{
          const wrap=h('div','plm-setting-field'),labelNode=h('label','',label),input=h(options?'select':'input');
          input.id=`plm-settings-${record.kind}-${record.slug}-${key}`;labelNode.htmlFor=input.id;
          if(options)for(const [value,label]of options){const option=h('option','',label);option.value=value;input.append(option);}else input.type=type;
          input.value=value;
          input.required=key!=='capacity';if(type==='number'){input.min='0';input.max='100000';input.step='1';}
          wrap.append(labelNode,input);form.append(wrap);fields[key]=input;
        };
        if(record.kind==='event'){
          field(t('Event starts'),'startsAt','datetime-local',date(record.startsAt));field(t('Event ends'),'endsAt','datetime-local',date(record.endsAt));
          field(t('Venue or online meeting address'),'location','text',record.location);
          field(t('Registration opens'),'opensAt','datetime-local',date(record.opensAt));field(t('Registration closes'),'closesAt','datetime-local',date(record.closesAt));
          field(t('Number of places (blank for unlimited)'),'capacity','number',record.capacity||'');
        }else{
          field(t('Entries open'),'startsAt','datetime-local',date(record.startsAt));field(t('Entries close'),'endsAt','datetime-local',date(record.endsAt));
          field(t('Contest rules address'),'rulesUrl','url',record.rulesUrl);
          form.append(h('p','plm-help',t('Dates and the rules link update on the signup form. Existing entries keep the rules they accepted.')));
        }
        field(t('Form language'),'language','select',record.language||'en',signupLanguageOptions(languages,record.language));
        const localStatus=h('p','plm-save-result');localStatus.setAttribute('role','status');localStatus.tabIndex=-1;
        const submit=action(t('Save signup settings'),()=>{});submit.type='submit';form.append(localStatus,submit);
        form.onsubmit=async e=>{
          e.preventDefault();submit.disabled=true;localStatus.textContent=t('Saving signup settings…');
          try{
            const update={...record};
            for(const [key,input]of Object.entries(fields))update[key]=input.type==='datetime-local'?wallTime(input.value,zone):key==='capacity'?Number(input.value||0):input.value;
            if(record.kind==='contest')validateURL(update.rulesUrl,true);
            record={...await api(prefix+'campaigns/'+(record.kind==='event'?'events':'contests'),{method:'POST',body:JSON.stringify(update)}),kind:record.kind};
            refresh();localStatus.textContent=t('Signup settings saved. The page form uses these settings automatically.');
          }catch(error){localStatus.textContent=error.message;localStatus.focus({preventScroll:true});}
          finally{submit.disabled=false;}
        };
        settings.append(form);
      });
    }
  }catch(error){status.textContent=error.message;content.append(action(t('Try again'),()=>{dialog.close();manage();}));}
}
function signupHandoff(){
  const id=location.hash.match(/^#\/editor\/page\/([a-f0-9]{24})/)?.[1];
  if(!id){document.getElementById('plm-signup-handoff')?.remove();return;}
  const header=document.querySelector('[data-testid="editor-header-actions"]')?.closest('.screen-exit-chrome-top')||document.querySelector('.gh-editor-header');
  header?.querySelector('[data-testid="editor-header-actions"]')?.classList.add('plm-native-actions');
  if(!header||header.dataset.plmSignupChecked===id)return;header.dataset.plmSignupChecked=id;
  api(admin+'pages/'+id+'/?include=tags').then(data=>{
    const page=data.pages[0];if(!header.isConnected||!page)return;
    const kind=page.custom_template==='custom-event-landing'||page.tags?.some(x=>x.name==='#gathered-type-event')?'event':page.custom_template==='custom-contest-landing'||page.tags?.some(x=>x.name==='#gathered-type-contest')?'contest':null;
    if(!kind)return;
    const banner=h('aside','plm-signup-handoff');banner.lang=studioLanguage();banner.id='plm-signup-handoff';
    banner.append(h('strong','',kind==='event'?t('Event page'):t('Contest page')),h('span','',t('Edit the title, text and image here. Dates, language and registration options are in signup details.')),action(t('Edit signup details'),()=>manage({slug:page.slug})));
    header.after(banner);
  }).catch(()=>{delete header.dataset.plmSignupChecked;});
}
async function exportList(record){
  const event=record.kind==='event',resource=event?'registrations':'entries',rows=[];
  let after=0;
  while(true){
    const data=await api(prefix+'campaigns/'+resource+'?after='+after+(event?'&event='+encodeURIComponent(record.slug):''));
    const batch=data[resource];for(const row of batch)if(event||row.contest===record.slug)rows.push(row);
    if(batch.length<100)break;after=batch.at(-1).seq;
  }
  const escape=value=>{let s=String(value??'');if(/^[\s]*[=+\-@]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';};
  const data=[['Name','Email','Phone (unverified)','Language','Received (UTC)',...(event?['Existing mailing-list contact','Known shop contact']:['Rules URL','Rules version'])],
    ...rows.map(row=>[row.data.name,row.data.email,row.data.phone,row.data.locale,row.created_at,
      ...(event?[row.data.memberMatch==='matched'?'Yes':row.data.memberMatch==='unavailable'?'Lookup unavailable':'No',row.data.knownContactIds?.length?'Yes':'No']:[row.data.rulesUrl,row.data.rulesVersion])])];
  const url=URL.createObjectURL(new Blob(['\uFEFF'+data.map(row=>row.map(escape).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}));
  const a=h('a');a.href=url;a.download=record.slug+'-'+resource+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),10000);
}
function handoff(){
  const id=location.hash.match(/^#\/editor\/post\/([a-f0-9]{24})/)?.[1];
  if(!id){document.getElementById('plm-email-handoff')?.remove();return;}
  const header=document.querySelector('.gh-editor-header')||document.querySelector('[data-testid="editor-header-actions"]')?.closest('.screen-exit-chrome-top');
  header?.querySelector('[data-testid="editor-header-actions"]')?.classList.add('plm-native-actions');
  if(!header||header.dataset.plmChecked===id)return;
  header.dataset.plmChecked=id;
  api(admin+'posts/'+id+'/?include=tags').then(data=>{
    const post=data.posts[0];
    if(!header.isConnected||post.status!=='draft'||!post.tags?.some(x=>x.name==='#gathered-type-newsletter'))return;
    const banner=h('aside','plm-email-handoff');banner.lang=studioLanguage();banner.id='plm-email-handoff';banner.setAttribute('aria-label',t('Newsletter next step'));
    const copy=h('span','',t('Review the message, then choose the newsletter, audience and delivery time. Nothing is sent until you confirm.'));
    const choose=action(t('Choose recipients'),async()=>{
      choose.disabled=true;
      try{
        const publish=await waitFor('[data-testid="editor-header-actions"] button[aria-label="Publish"]:not(:disabled)');
        publish.click();
        const type=await waitFor('[data-testid="publish-setting-publish-type"] > button');
        if(type.disabled)throw Error(t('Email sending is unavailable. Check the newsletter settings before sending.'));
        if(type.getAttribute('aria-expanded')!=='true')type.click();
        const emailOnly=await waitFor('#publish-type-send');
        if(emailOnly.disabled||emailOnly.getAttribute('aria-disabled')==='true')throw Error(t('Email sending is unavailable. Check the newsletter settings before sending.'));
        emailOnly.click();
        const recipients=await waitFor('[data-testid="publish-setting-email-recipients"] > button');
        if(recipients.getAttribute('aria-expanded')!=='true')recipients.click();
      }catch(error){copy.textContent=error.message;}
      finally{choose.disabled=false;}
    },'plm-handoff-button');
    banner.append(h('strong','',t('Your email draft is ready.')),copy,choose);
    header.after(banner);
    try{const key='gathered-type-email-review-'+id;if(sessionStorage.getItem(key)){sessionStorage.removeItem(key);choose.click();}}catch{}
  }).catch(()=>{delete header.dataset.plmChecked;});
}
function waitFor(selector){
  const existing=document.querySelector(selector);if(existing)return Promise.resolve(existing);
  return new Promise((resolve,reject)=>{
    const observer=new MutationObserver(()=>{const node=document.querySelector(selector);if(node){clearTimeout(timer);observer.disconnect();resolve(node);}});
    const timer=setTimeout(()=>{observer.disconnect();reject(Error(t('Delivery options could not be opened. Use Publish, select Email only, then check your recipients.')));},8000);
    observer.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['disabled','aria-disabled']});
  });
}
function scan(){if(scheduled)return;scheduled=true;requestAnimationFrame(()=>{scheduled=false;mount();handoff();signupHandoff();});}
new MutationObserver(scan).observe(document.body,{childList:true,subtree:true});window.addEventListener('hashchange',scan);scan();
