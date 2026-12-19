// LIFE 4.0.0 — cache the public application shell only, not account data.
const CACHE='life-shell-v4.0.0';
const SHELL=new URL('index.html',self.registration.scope).href;
const ROOT=new URL('./',self.registration.scope).href;
const SDK='https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2';
async function timelyFetch(request,ms=4500){
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),ms);
 try{return await fetch(request,{signal:controller.signal})}finally{clearTimeout(timer)}
}
self.addEventListener('install',event=>{
 event.waitUntil((async()=>{
  const cache=await caches.open(CACHE);
  const shell=await timelyFetch(new Request(SHELL,{cache:'reload'}),10000);
  if(!shell.ok)throw Error('LIFE shell unavailable');
  await cache.put(SHELL,shell);
  try{const sdk=await timelyFetch(new Request(SDK,{mode:'cors',cache:'reload',credentials:'omit'}),5000);if(sdk.ok)await cache.put(SDK,sdk)}catch(e){/* Auth SDK can be fetched when online again. */}
  await self.skipWaiting();
 })());
});
self.addEventListener('activate',event=>{
 event.waitUntil((async()=>{for(const k of await caches.keys())if(k.startsWith('life-shell-')&&k!==CACHE)await caches.delete(k);await self.clients.claim()})());
});
self.addEventListener('fetch',event=>{
 const req=event.request;if(req.method!=='GET')return;
 const u=new URL(req.url),path=u.origin+u.pathname;
 if(req.mode==='navigate'&&(path===ROOT||path===SHELL)){
  event.respondWith((async()=>{
   const cache=await caches.open(CACHE);
   try{
    const r=await timelyFetch(req);
    if(r.ok&&!u.search&&!r.redirected&&r.headers.get('content-type')?.includes('text/html'))try{await cache.put(SHELL,r.clone())}catch(e){}
    if(r.status>=500){const cached=await cache.match(SHELL);if(cached)return cached}
    return r;
   }catch(e){return await cache.match(SHELL)||new Response('Conecte-se à internet para abrir o LIFE.',{status:503,headers:{'Content-Type':'text/plain; charset=utf-8'}})}
  })());
 }else if(req.url===SDK&&req.destination==='script'){
  event.respondWith((async()=>{const cache=await caches.open(CACHE),cached=await cache.match(SDK);if(cached)return cached;const r=await timelyFetch(req,8000);if(r.ok)try{await cache.put(SDK,r.clone())}catch(e){}return r})());
 }
 // All API, auth and other requests pass through without caching.
});
