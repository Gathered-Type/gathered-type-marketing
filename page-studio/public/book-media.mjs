// One rendering/upload pipeline shared by book pages and book announcement emails.
export async function createBookMedia({request, upload, cover, spine = null, title, author,
  audio = null, paperback = true, binding = 'paperback', pageCount = null, fileBase = 'book', scenes = null,
  current = () => true, progress = () => {}, format = 'webp'}) {
  const result = await request({cover, spine, title, author, audio, paperback, binding, pageCount});
  if (!current()) return null;
  const entries = Object.entries(result.scenes).filter(([name]) => !scenes || scenes.includes(name));
  const images = {}, queue = [...entries];
  let failed = false;
  const live = () => !failed && current();
  progress({status:'uploading', images, done:0, total:entries.length, palette:result.palette});
  const worker = async () => {
    while (queue.length && live()) {
      const [name, scene] = queue.shift();
      let blob = await (await fetch(scene.data)).blob();
      if (format === 'png') {
        const bitmap = await createImageBitmap(blob);
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width; canvas.height = bitmap.height;
        canvas.getContext('2d').drawImage(bitmap,0,0); bitmap.close();
        blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
        if (!blob) throw Error('The email image could not be prepared. Try the flat cover.');
      }
      if (!live()) return null;
      const src = await upload(blob, `${fileBase}-${name}.${format}`);
      if (!live()) return null;
      images[name] = {src, size:[scene.width,scene.height]};
      progress({status:'uploading', images:{...images}, done:Object.keys(images).length, total:entries.length, palette:result.palette});
    }
  };
  try { await Promise.all([worker(),worker(),worker()]); }
  catch(error) { failed = true; throw error; }
  return current() ? {images, palette:result.palette} : null;
}
