// Public event and contest forms. Identity remains self-reported; no subscription changes.
const installed = null; // Populated in the install-specific image.
let packsPromise;
let sequence = 0;
const khmerDigits = value => String(value).replace(/\d/g, digit=>'០១២៣៤៥៦៧៨៩'[Number(digit)]);
const khmerMonths = ['មករា','កុម្ភៈ','មីនា','មេសា','ឧសភា','មិថុនា','កក្កដា','សីហា','កញ្ញា','តុលា','វិច្ឆិកា','ធ្នូ'];
const h = (tag, cls, text) => { const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n; };
function safeURL(value) { try { const u=new URL(value);return /^https?:$/.test(u.protocol)&&!u.username&&!u.password?u.href:null; }catch{return null;} }
export function calendarFile(event, title, url, now = new Date()) {
  const escape = v => String(v||'').replace(/\\/g,'\\\\').replace(/\r?\n/g,'\\n').replace(/,/g,'\\,').replace(/;/g,'\\;');
  const stamp = v => new Date(v).toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z$/,'Z');
  const lines=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//' + (installed?.shortName ?? 'Gathered Type') + '//Events//EN','CALSCALE:GREGORIAN','BEGIN:VEVENT',
    'UID:'+escape(event.slug)+'@'+(installed?.landingDomain ?? location.hostname),'DTSTAMP:'+stamp(now),'DTSTART:'+stamp(event.startsAt*1000),'DTEND:'+stamp(event.endsAt*1000),
    'SUMMARY:'+escape(title),'LOCATION:'+escape(event.location),'URL:'+escape(url),'END:VEVENT','END:VCALENDAR',''];
  const bytes=new TextEncoder();
  return lines.map(line=>{const rows=[];let part='',length=0;for(const c of line){const size=bytes.encode(c).length;if(length+size>75){rows.push(part);part=' ';length=1;}part+=c;length+=size;}rows.push(part);return rows.join('\r\n');}).join('\r\n');
}
async function request(url, options={}) {
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),15000);
  try {
    const r=await fetch(url,{cache:'no-store',...options,signal:controller.signal});
    const data=await r.json().catch(()=>({}));
    if(!r.ok){const error=Error(data.error||'Unavailable');error.code=data.code;error.status=r.status;throw error;}
    return data;
  }finally{clearTimeout(timer);}
}
function stylesheet() {
  if(document.querySelector('link[data-gathered-type-signup-css]'))return;
  const base=h('link');base.rel='stylesheet';base.href='/_gathered-type/basecoat-forms.css';document.head.append(base);
  const link=h('link');link.rel='stylesheet';link.href='/_gathered-type/signup-form.css';link.dataset.gatheredTypeSignupCss='true';document.head.append(link);
}
export async function mount(kind) {
  packsPromise ??= Promise.resolve(installed?.packs ?? request('/_gathered-type/form-languages.json')).catch(error => {
    packsPromise = undefined;
    throw error;
  });
  const packs = await packsPromise;
  stylesheet();
  for(const host of document.querySelectorAll(`[data-gathered-type-${kind}]`)){
    if(host.dataset.loaded)continue;host.dataset.loaded='true';
    const slug=host.dataset[kind==='event'?'gatheredTypeEvent':'gatheredTypeContest'];
    if(!/^[a-z0-9-]{1,63}$/.test(slug))continue;
    host.classList.add('pp-signup');
    const endpoint=`/_gathered-type/public/${kind==='event'?'events':'contests'}/${slug}`;
    const findLanguage = locale => {
      const tag = locale?.toLowerCase();
      return Object.keys(packs).find(key => key.toLowerCase() === tag)
        || Object.keys(packs).find(key => key === tag?.split('-')[0]);
    };
    const explicit = host.dataset.language || host.closest('[lang]')?.lang;
    let lang, t, config, loadedAt;
    function useLanguage(locale) {
      lang = findLanguage(locale) || findLanguage(explicit) || installed?.locale || 'en';
      t = packs[lang].form;
      host.lang = lang;
      host.dir = packs[lang].direction;
    }
    useLanguage(explicit);
    const parts=value=>Object.fromEntries(new Intl.DateTimeFormat('en-GB',{year:'numeric',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23',timeZone:config.timezone||installed?.timeZone||'UTC'}).formatToParts(value*1000).map(x=>[x.type,x.value]));
    const date=value=>{if(lang==='km'){const p=parts(value);return `${khmerDigits(p.day)} ${khmerMonths[Number(p.month)-1]} ${khmerDigits(p.year)}`;}return new Intl.DateTimeFormat(lang,{dateStyle:'long',timeZone:config.timezone||installed?.timeZone||'UTC'}).format(value*1000);};
    const time=value=>{if(lang==='km'){const p=parts(value);return khmerDigits(`${p.hour}:${p.minute}`);}return new Intl.DateTimeFormat(lang,{hour:'numeric',minute:'2-digit',timeZone:config.timezone||installed?.timeZone||'UTC'}).format(value*1000);};
    const zonename=value=>new Intl.DateTimeFormat(lang,{timeZone:config.timezone||installed?.timeZone||'UTC',timeZoneName:'short'}).formatToParts(value*1000).find(x=>x.type==='timeZoneName')?.value||'';
    const dateTime=value=>`${date(value)} · ${time(value)} ${zonename(value)}`;
    const notice=(title,message,cls='')=>{const n=h('section','pp-signup-notice '+cls);n.append(h('h3','',title),h('p','',message));return n;};
    function details(){
      const dl=h('dl','pp-signup-details');
      const row=(label,value)=>{const wrap=h('div');wrap.append(h('dt','',label));const dd=h('dd');dd.append(value);wrap.append(dd);dl.append(wrap);};
      if(kind==='event'){
        row(t.when,date(config.startsAt)+(date(config.startsAt)!==date(config.endsAt)?' – '+date(config.endsAt):''));
        row(t.time,`${time(config.startsAt)} – ${time(config.endsAt)} ${zonename(config.startsAt)}`);
        const link=safeURL(config.location);
        if(link){const a=h('a','',t.online);a.href=link;a.target='_blank';a.rel='noopener noreferrer';row(t.where,a);}else row(t.where,config.location);
      }else{row(t.opens,dateTime(config.startsAt));row(t.closes,dateTime(config.endsAt));}
      return dl;
    }
    function rules(){const a=h('a','pp-signup-rules',t.rules);a.href=config.rulesUrl;a.target='_blank';a.rel='noopener noreferrer';return a;}
    async function load(){
      host.setAttribute('aria-busy','true');host.replaceChildren(h('p','pp-signup-loading',t.loading));
      try{
        config=await request(endpoint);loadedAt=Date.now();
        useLanguage(config.language);
        if(kind==='contest'&&!safeURL(config.rulesUrl))throw Error('Invalid rules');
        render();
      }catch{
        const fail=notice(t.unavailable,'','pp-signup-error');const retry=h('button','btn pp-signup-secondary',t.retry);retry.type='button';retry.onclick=load;fail.append(retry);host.replaceChildren(fail);
      }finally{host.removeAttribute('aria-busy');}
    }
    function render(){
      host.replaceChildren();
      const title=h('h2','pp-signup-title',kind==='event'?t.eventTitle:t.contestTitle);host.append(title,details());
      const now=Date.now()/1000,opens=kind==='event'?config.opensAt:config.startsAt,closes=kind==='event'?config.closesAt:config.endsAt;
      if(config.publication===false){host.append(notice(t.preview,t.previewHelp));return;}
      if(config.publication===null){const n=notice(t.unavailable,'');const retry=h('button','btn pp-signup-secondary',t.retry);retry.type='button';retry.onclick=load;n.append(retry);host.append(n);return;}
      if(!config.enabled){host.append(notice(t.paused,t.pausedHelp));return;}
      if(now<opens){host.append(notice(t.scheduled,`${t.scheduledHelp} ${dateTime(opens)}.`));return;}
      if(now>=closes){host.append(notice(t.closed,t.closedHelp));if(kind==='contest')host.append(rules());return;}
      const full=kind==='event'&&config.capacity>0&&config.registrations>=config.capacity;
      if(full)host.append(notice(t.full,t.fullHelp));
      else if(kind==='event'&&config.capacity>0)host.append(h('p','pp-signup-availability',`${new Intl.NumberFormat(lang).format(Math.max(0,config.capacity-(config.registrations||0)))} ${t.places}`));
      const form=h('form','pp-signup-form');form.noValidate=true;
      const fields=h('fieldset','pp-signup-fields');
      const legend=h('legend','pp-signup-sr',kind==='event'?t.eventTitle:t.contestTitle);fields.append(legend);
      const id=`pp-${kind}-${++sequence}`,inputs={},errors={};let mode='email';
      function field(key,label,type,required=true,help=''){
        const group=h('div','pp-signup-field'),input=h('input','input');input.id=id+'-'+key;input.name=key;input.type=type;input.required=required;input.maxLength=key==='phone'?50:191;input.autocomplete=type==='tel'?'tel':key;
        const labelNode=h('label','',label);labelNode.htmlFor=input.id;const error=h('p','pp-signup-field-error');error.id=input.id+'-error';error.hidden=true;
        const description=h('p','pp-signup-help',help);description.id=input.id+'-help';description.hidden=!help;input.setAttribute('aria-describedby',`${description.id} ${error.id}`);
        input.oninput=()=>{input.removeAttribute('aria-invalid');error.hidden=true;};group.append(labelNode,input,description,error);fields.append(group);inputs[key]=input;errors[key]=error;return {group,input,label:labelNode,help:description};
      }
      field('name',t.name,'text');
      let contact;
      if(kind==='event'){
        const choices=h('fieldset','pp-signup-method'),legend=h('legend','',t.contact);choices.append(legend);
        const choose=(value,label)=>{const l=h('label'),radio=h('input');radio.type='radio';radio.name=id+'-method';radio.value=value;radio.checked=value==='email';radio.onchange=()=>{
          mode=value;contact.label.textContent=mode==='email'?t.email:t.phone;contact.input.type=mode==='email'?'email':'tel';contact.input.autocomplete=mode==='email'?'email':'tel';contact.input.value='';contact.input.removeAttribute('aria-invalid');errors.contact.hidden=true;contact.help.textContent=mode==='email'?t.contactHelp:t.phoneHelp;contact.input.focus();
        };l.append(radio,h('span','',label));choices.append(l);};choose('email',t.byEmail);choose('phone',t.byPhone);fields.append(choices);
        contact=field('contact',t.email,'email',true,t.contactHelp);contact.input.autocomplete='email';
      }else{field('phone',t.phone,'tel',true,t.phoneHelp);field('email',t.optionalEmail,'email',false);}
      const trap=h('input');trap.name='website';trap.tabIndex=-1;trap.autocomplete='off';trap.className='pp-signup-trap';trap.setAttribute('aria-hidden','true');fields.append(trap);
      let agreement,agreementLink;
      if(kind==='contest'){
        const group=h('div','pp-signup-agreement'),label=h('label');agreement=h('input');agreement.type='checkbox';agreement.required=true;agreement.id=id+'-rules';label.htmlFor=agreement.id;label.append(agreement,h('span','',t.agree));
        const error=h('p','pp-signup-field-error');error.id=agreement.id+'-error';error.hidden=true;agreement.setAttribute('aria-describedby',error.id);agreement.onchange=()=>{agreement.removeAttribute('aria-invalid');error.hidden=true;};inputs.rules=agreement;errors.rules=error;agreementLink=rules();group.append(agreementLink,label,error);fields.append(group);
      }
      const status=h('p','pp-signup-status');status.setAttribute('role','status');status.tabIndex=-1;
      const submit=h('button','btn pp-signup-submit',full?t.check:kind==='event'?t.submitEvent:t.submitContest);submit.type='submit';
      const privacy=h('p','pp-signup-privacy',kind==='event'?t.eventPrivacy:t.contestPrivacy);
      form.append(fields,status,submit,privacy);host.append(form);
      function invalid(key,message){const input=inputs[key];input.setAttribute('aria-invalid','true');errors[key].textContent=message;errors[key].hidden=false;input.focus();}
      form.onsubmit=async e=>{
        e.preventDefault();if(submit.disabled)return;status.textContent='';
        if(!inputs.name.value.trim())return invalid('name',t.nameError);
        const email=kind==='event'?(mode==='email'?inputs.contact.value.trim():''):inputs.email.value.trim();
        const phone=kind==='event'?(mode==='phone'?inputs.contact.value.trim():''):inputs.phone.value.trim();
        if(kind==='event'&&!inputs.contact.value.trim())return invalid('contact',mode==='email'?t.emailError:t.phoneError);
        if(email&&!(kind==='event'?inputs.contact:inputs.email).validity.valid)return invalid(kind==='event'?'contact':'email',t.emailError);
        if(kind==='contest'&&!phone)return invalid('phone',t.phoneError);
        if(kind==='contest'&&!agreement.checked)return invalid('rules',t.rulesError);
        fields.disabled=true;submit.disabled=true;form.setAttribute('aria-busy','true');const label=submit.textContent;submit.textContent=t.sending;
        try{
          const data={name:inputs.name.value.trim(),email,phone,locale:lang,website:trap.value,...(kind==='contest'?{rulesAccepted:agreement.checked,rulesVersion:config.version}:{})};
          const send=async()=>{await new Promise(resolve=>setTimeout(resolve,Math.max(0,1100-(Date.now()-loadedAt))));return request(endpoint+(kind==='event'?'/registrations':'/entries'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...data,token:config.token})});};
          const refresh=async()=>{config=await request(endpoint);loadedAt=Date.now();};
          if(Date.now()-loadedAt>840000)await refresh();
          try{await send();}catch(error){if(error.code==='token'){await refresh();await send();}else throw error;}
          const receipt=notice(kind==='event'?t.receivedEvent:t.receivedContest,kind==='event'?t.receivedEventHelp:t.receivedContestHelp,'pp-signup-receipt');receipt.tabIndex=-1;receipt.setAttribute('role','status');
          if(kind==='event'){
            receipt.append(details());
            const calendar=h('button','btn pp-signup-secondary',t.calendar);calendar.type='button';calendar.onclick=()=>{
              const title=document.querySelector('.pp-campaign-title')?.textContent||config.title;
              const url=URL.createObjectURL(new Blob([calendarFile(config,title,location.origin+location.pathname)],{type:'text/calendar;charset=utf-8'}));const a=h('a');a.href=url;a.download=slug+'.ics';a.click();setTimeout(()=>URL.revokeObjectURL(url),10000);
            };receipt.append(calendar);
          }else receipt.append(rules());
          host.replaceChildren(receipt);receipt.focus({preventScroll:true});
        }catch(error){
          fields.disabled=false;submit.disabled=false;
          if(error.code==='rules_changed'){
            const fresh=await request(endpoint).catch(()=>null);if(fresh){config=fresh;loadedAt=Date.now();if(safeURL(fresh.rulesUrl))agreementLink.href=fresh.rulesUrl;}
            agreement.checked=false;invalid('rules',t.rulesChanged);
          }
          else if(['phone','email','rules'].includes(error.code))invalid(kind==='event'?'contact':error.code,error.code==='phone'?t.phoneError:error.code==='rules'?t.rulesError:t.emailError);
          else if(error.code==='full')status.textContent=t.full;
          else if(error.code==='closed')status.textContent=t.closed;
          else status.textContent=error.status?t.genericError:t.networkError;
          if(status.textContent)status.focus({preventScroll:true});
        }finally{fields.disabled=false;submit.disabled=false;submit.textContent=label;form.removeAttribute('aria-busy');}
      };
    }
    load();
  }
}
