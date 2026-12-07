/* Optional material atlases sampled from surface probes.
   The response curves preserve the cover coordinates and lettering while adding
   paper/cloth grain and photographic surface light. Geometry stays adjustable. */
(() => {
  const procedural = new URLSearchParams(location.search).get('materials') === 'procedural';
  const ROOT = '/page-studio/mockups/materials/';
  const atlases = new Map(), covers = new Map();
  let manifest;
  class MissingMaterial extends Error {}
  const image = src => new Promise((resolve,reject) => {
    const img = new Image(); img.onload = () => resolve(img); img.onerror = reject; img.src = src;
  });
  async function atlas(kind) {
    if (!manifest) manifest = fetch(ROOT+'manifest.json').then(r => {
      if (r.status === 404) throw new MissingMaterial('The book material manifest is missing.');
      if (!r.ok) throw Error('Book materials could not be loaded.');
      return r.json();
    });
    if (!atlases.has(kind)) atlases.set(kind,(async () => {
      const meta = (await manifest).materials[kind];
      if (!meta) throw new MissingMaterial(`Missing ${kind} book material.`);
      const url = ROOT+meta.file;
      const img = await image(url).catch(async error => {
        const response = await fetch(url, { method: 'HEAD' });
        if (response.status === 404) throw new MissingMaterial(`Missing ${kind} book material atlas.`);
        throw error;
      });
      if (img.width !== meta.width*meta.levels.length || img.height !== meta.height)
        throw Error('The book material atlas does not match its manifest.');
      return {meta,img};
    })());
    return atlases.get(kind);
  }
  window.prepareBookMaterial = (cover,binding='paperback') => {
    if (procedural) return cover;
    const kind = ['hardcover','cloth'].includes(binding) ? binding : 'paperback';
    const key = kind+':'+cover;
    if (!covers.has(key)) {
      const job = (async () => {
        const [{meta,img:surface},front] = await Promise.all([atlas(kind),image(cover)]);
        const w=front.width,h=front.height,canvas=new OffscreenCanvas(w,h),g=canvas.getContext('2d');
        g.drawImage(front,0,0);
        const pixels=g.getImageData(0,0,w,h),data=pixels.data;
        const probes=meta.levels.map((_,index) => {
          const c=new OffscreenCanvas(w,h),x=c.getContext('2d');
          x.drawImage(surface,index*meta.width,0,meta.width,meta.height,0,0,w,h);
          return x.getImageData(0,0,w,h).data;
        });
        for(let i=0;i<data.length;i+=4) for(let channel=0;channel<3;channel++) {
          const value=data[i+channel]/255; let low=0;
          while(low<meta.levels.length-2 && value>meta.levels[low+1]) low++;
          const t=(value-meta.levels[low])/(meta.levels[low+1]-meta.levels[low]);
          const response=probes[low][i+channel]+(probes[low+1][i+channel]-probes[low][i+channel])*t;
          const black=meta.calibration.black[channel],white=meta.calibration.white[channel];
          data[i+channel]=(response-black)*255/(white-black);
        }
        g.putImageData(pixels,0,0);
        const blob=await canvas.convertToBlob({type:'image/webp',quality:.95});
        return new Promise((resolve,reject) => {
          const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsDataURL(blob);
        });
      })().catch(error => {
        if (error instanceof MissingMaterial) return cover;
        throw error;
      });
      if(covers.size>=12) covers.delete(covers.keys().next().value);
      covers.set(key,job);
      job.catch(() => covers.delete(key));
    }
    return covers.get(key);
  };
})();
