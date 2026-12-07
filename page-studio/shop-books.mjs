// Server-to-server catalog client. Only this fixed endpoint receives the key.
export function createShopCatalog({ origin = process.env.SHOP_ORIGIN || '', key = process.env.SHOP_BOOKS_KEY || '' } = {}) {
  let base;
  try {
    base = new URL(origin);
    if (base.username || base.password || base.pathname !== '/' || base.search || base.hash ||
      !(base.protocol === 'https:' || (base.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)))) base = null;
  } catch {}
  const enabled = Boolean(base && key.length >= 32);
  return { enabled, async get(params) {
    if (!enabled) throw Object.assign(Error('The shop catalog is not connected yet. Enter the book details below.'), {status:503});
    const url = new URL('/marketing-api/books', base);
    for (const name of ['q', 'offset', 'id', 'image']) if (params.has(name)) url.searchParams.set(name, params.get(name));
    try {
      const response = await fetch(url, { headers:{Authorization:`Bearer ${key}`}, redirect:'error', signal:AbortSignal.timeout(15000) });
      if (!response.ok) throw Object.assign(Error('The shop catalog could not be loaded. Try again, or enter the book details below.'), {status: response.status === 404 ? 404 : 503});
      const chunks = []; let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > 16 * 1024 * 1024) throw Error('Catalog response too large');
        chunks.push(chunk);
      }
      const body = Buffer.concat(chunks);
      if (params.has('image')) {
        if (!response.headers.get('content-type')?.startsWith('image/jpeg')) throw Error('Invalid image');
        return {body, image:true};
      }
      const data = JSON.parse(body.toString('utf8'));
      if (!Array.isArray(data.books)) throw Error('Invalid catalog');
      return {data};
    } catch (error) {
      throw Object.assign(Error(error.status ? error.message : 'The shop is not responding. Try again, or enter the book details below.'), {status: error.status || 503});
    }
  }};
}
