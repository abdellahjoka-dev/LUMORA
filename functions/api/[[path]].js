const LEGACY_ORIGIN = "https://lumora-q55u.onrender.com";
const EVENTS = new Set(["page_view","catalogue_loaded","catalogue_failed","detail_opened","watch_clicked","ad_popup_opened","ad_popup_blocked","player_iframe_loaded","player_iframe_error"]);
const POSTER_IDS = ["06f16165-2d32-4c97-bfc1-f8c9a828a92e","105a1e11-37df-483c-b2f1-8bbc6ad8b676","2a62ee24-90a3-46c3-b72e-2844bf111a99","306cc11a-bcc0-4866-bc51-b5675e7044cd","45acf5fe-7a4f-469c-9263-ddfe88f29f95","4e8840cb-591b-4e32-9547-d2185ca4637b","5187ea10-16d6-4dd0-bde1-257e86ba03af","6c4aec54-493b-46d0-b851-c6b4d8450899","776448f7-e6b8-49e1-bcd7-e416cda857d6","88e72e97-cd23-4f75-ac1d-6d8970f3400e","a428638c-983c-4895-8753-bb65410b5030","bc47760a-b281-4209-be04-2c854330df77","bcb50a85-791f-4209-b710-50c9b536bd1e","d60ffc23-05b8-4869-8fe5-9218d988ac1d","ebd8ee94-695f-4665-89ac-ad39f72b0bdb","ec60656c-0e14-4317-9ecf-986be1ecad25"];
const json = (data, status=200, headers={}) => new Response(JSON.stringify(data), {status, headers:{"Content-Type":"application/json; charset=utf-8", "Cache-Control":"no-store", ...headers}});
const fail = (message, status=400) => json({error:message}, status);
const hex = bytes => [...new Uint8Array(bytes)].map(x=>x.toString(16).padStart(2,"0")).join("");
async function sign(value, secret) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), {name:"HMAC",hash:"SHA-256"}, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value)));
}
function safeEqual(a,b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff=0; for(let i=0;i<a.length;i++) diff |= a.charCodeAt(i)^b.charCodeAt(i); return diff===0;
}
async function validSession(request, env) {
  if (!env.SESSION_SECRET) return false;
  const raw=request.headers.get("Cookie")||"";
  const pair=raw.split(";").map(x=>x.trim()).find(x=>x.startsWith("lumora_admin="));
  if(!pair) return false;
  let token; try{token=decodeURIComponent(pair.slice("lumora_admin=".length))}catch{return false}
  const [expires,signature]=token.split(".");
  if(!expires || !signature || !/^\d+$/.test(expires) || Number(expires)<Date.now()) return false;
  return safeEqual(signature, await sign(expires,env.SESSION_SECRET));
}
async function admin(request,env){return await validSession(request,env)}
async function bodyJson(request){try{return await request.json()}catch{return {}}}
async function cleanMovie(data,origin){
  const title=String(data.title||"").trim().slice(0,140);
  const description=String(data.description||"").trim().slice(0,2500);
  const poster=String(data.poster||"").trim();
  const embed=String(data.embed||"").trim();
  if(!title||!poster||!embed) throw new Error("Title, poster image and OK.ru embed URL are required");
  let p,e; try{p=new URL(poster);e=new URL(embed)}catch{throw new Error("Invalid URL")}
  if(p.protocol!=="https:"||p.origin!==origin||!p.pathname.startsWith("/api/posters/")) throw new Error("Poster image must be uploaded to LUMORA");
  if(e.protocol!=="https:"||!["ok.ru","www.ok.ru","odnoklassniki.ru","www.odnoklassniki.ru"].includes(e.hostname)||!e.pathname.startsWith("/videoembed/")) throw new Error("Only official OK.ru videoembed links are allowed");
  return {title,description,poster:p.href,embed:e.href};
}
async function posterResponse(id,env){
  if(!/^[a-f0-9-]{36}$/i.test(id)) return new Response(null,{status:404});
  let object=await env.MEDIA.get("posters/"+id);
  if(!object){
    const upstream=await fetch(LEGACY_ORIGIN+"/api/posters/"+encodeURIComponent(id));
    if(!upstream.ok) return new Response(null,{status:upstream.status===404?404:503});
    const mime=upstream.headers.get("content-type")||"application/octet-stream";
    const bytes=await upstream.arrayBuffer();
    await env.MEDIA.put("posters/"+id,bytes,{httpMetadata:{contentType:mime}});
    object=await env.MEDIA.get("posters/"+id);
  }
  const headers=new Headers();
  object.writeHttpMetadata(headers);
  headers.set("Cache-Control","public, max-age=31536000, immutable");
  headers.set("X-Content-Type-Options","nosniff");
  return new Response(object.body,{headers});
}
export async function onRequest({request,env}) {
  const url=new URL(request.url), path=url.pathname;
  if(!path.startsWith("/api/")) return fail("Not found",404);
  if(!env.DB||!env.MEDIA) return fail("Cloudflare storage bindings are not ready",503);

  // One-time migration utility. Remove this branch after the poster copy is verified.
  if(path==="/api/migrate/posters" && request.method==="POST"){
    if(!env.MIGRATION_TOKEN || !safeEqual(request.headers.get("Authorization")||"","Bearer "+env.MIGRATION_TOKEN)) return fail("Not found",404);
    let copied=0,failed=[];
    for(const id of POSTER_IDS){
      try{
        if(await env.MEDIA.head("posters/"+id)){copied++;continue}
        const upstream=await fetch(LEGACY_ORIGIN+"/api/posters/"+id);
        if(!upstream.ok) throw new Error("source HTTP "+upstream.status);
        const mime=upstream.headers.get("content-type")||"image/png";
        const bytes=await upstream.arrayBuffer();
        await env.MEDIA.put("posters/"+id,bytes,{httpMetadata:{contentType:mime}});
        copied++;
      }catch(e){failed.push({id,error:String(e.message||e)})}
    }
    return json({copied,failed,total:POSTER_IDS.length});
  }

  if(path==="/api/health" && request.method==="GET"){
    try{await env.DB.prepare("SELECT 1 AS ok").first();return json({ok:true,service:"LUMORA",storage:"cloudflare"})}
    catch{return fail("Database unavailable",503)}
  }
  const posterMatch=path.match(/^\/api\/posters\/([^/]+)$/);
  if(posterMatch && request.method==="GET") return posterResponse(posterMatch[1],env);

  if(path==="/api/telemetry" && request.method==="POST"){
    const data=await bodyJson(request), eventType=String(data.eventType||"");
    if(!EVENTS.has(eventType)) return fail("Unsupported event");
    const runId=String(data.testRunId||"").slice(0,80)||null;
    const sessionId=String(data.sessionId||"").slice(0,80)||null;
    let detail="{}"; try{detail=JSON.stringify(data.detail&&typeof data.detail==="object"?data.detail:{}).slice(0,2000)}catch{}
    try{await env.DB.prepare("INSERT INTO lumora_telemetry(event_type,test_run_id,session_id,detail) VALUES(?,?,?,?)").bind(eventType,runId,sessionId,detail).run();return json({ok:true},202)}
    catch{return fail("Telemetry temporarily unavailable",503)}
  }
  if(path==="/api/ad-settings" && request.method==="GET"){
    try{const a=await env.DB.prepare("SELECT url,show_detail,show_card_watch,show_modal_watch FROM ad_settings WHERE id=1").first()||{};return json({url:a.url||"",detail:!!a.show_detail,cardWatch:!!a.show_card_watch,modalWatch:!!a.show_modal_watch})}
    catch{return fail("Ad settings unavailable",503)}
  }
  if(path==="/api/movies" && request.method==="GET"){
    try{const {results}=await env.DB.prepare("SELECT id,title,description,poster,embed,created_at FROM movies WHERE published=1 ORDER BY created_at DESC").all();return json(results)}
    catch{return fail("Movie catalogue temporarily unavailable",503)}
  }
  if(path==="/api/admin/login" && request.method==="POST"){
    if(!env.ADMIN_PASSWORD||!env.SESSION_SECRET) return fail("Admin authentication is not configured",503);
    const data=await bodyJson(request), supplied=String(data.password||"");
    if(!safeEqual(supplied,env.ADMIN_PASSWORD)) return fail("Incorrect access key",401);
    const expires=String(Date.now()+8*60*60*1000), value=encodeURIComponent(expires+"."+await sign(expires,env.SESSION_SECRET));
    return json({ok:true},200,{"Set-Cookie":"lumora_admin="+value+"; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800; Secure"});
  }
  if(path==="/api/admin/logout" && request.method==="POST"){
    if(!await admin(request,env)) return fail("Admin authentication required",401);
    return json({ok:true},200,{"Set-Cookie":"lumora_admin=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0; Secure"});
  }
  if(path.startsWith("/api/admin/") && !await admin(request,env)) return fail("Admin authentication required",401);

  if(path==="/api/admin/analytics" && request.method==="GET"){
    try{
      const hours=Math.min(168,Math.max(1,Number(url.searchParams.get("hours"))||24));
      const cutoff="-"+hours+" hours";
      const events=await env.DB.prepare("SELECT event_type,COUNT(*) AS count,COUNT(DISTINCT session_id) AS sessions FROM lumora_telemetry WHERE created_at>=datetime('now',?) GROUP BY event_type ORDER BY count DESC").bind(cutoff).all();
      const failures=await env.DB.prepare("SELECT event_type,detail,created_at FROM lumora_telemetry WHERE created_at>=datetime('now',?) AND event_type IN ('catalogue_failed','player_iframe_error','ad_popup_blocked') ORDER BY created_at DESC LIMIT 100").bind(cutoff).all();
      return json({hours,events:events.results,failures:failures.results.map(x=>({...x,detail:(()=>{try{return JSON.parse(x.detail)}catch{return x.detail}})()}))});
    }catch{return fail("Analytics unavailable",503)}
  }
  if(path==="/api/admin/movies" && request.method==="GET"){
    try{const {results}=await env.DB.prepare("SELECT * FROM movies ORDER BY created_at DESC").all();return json(results)}
    catch{return fail("Movie list unavailable",503)}
  }
  if(path==="/api/admin/ad-settings" && request.method==="PUT"){
    try{
      const data=await bodyJson(request), smart=String(data.url||"").trim();
      if(smart){const u=new URL(smart);if(u.protocol!=="https:")throw new Error("Smartlink must use HTTPS")}
      await env.DB.prepare("UPDATE ad_settings SET url=?,show_detail=?,show_card_watch=?,show_modal_watch=?,updated_at=? WHERE id=1").bind(smart,data.detail?1:0,data.cardWatch?1:0,data.modalWatch?1:0,new Date().toISOString()).run();
      return json({ok:true});
    }catch(e){return fail(e.message||"Invalid Smartlink")}
  }
  if(path==="/api/admin/posters" && request.method==="POST"){
    const mime=request.headers.get("content-type")||"";
    if(!["image/jpeg","image/png","image/webp","image/gif"].includes(mime)) return fail("Unsupported or invalid image file",415);
    const bytes=await request.arrayBuffer();
    if(!bytes.byteLength||bytes.byteLength>3*1024*1024) return fail("Choose an image up to 3 MB");
    const b=new Uint8Array(bytes);
    const valid=mime==="image/jpeg"?(b.length>=3&&b[0]===255&&b[1]===216&&b[2]===255):mime==="image/png"?(b.length>=8&&[137,80,78,71,13,10,26,10].every((v,i)=>b[i]===v)):mime==="image/webp"?(b.length>=12&&String.fromCharCode(...b.slice(0,4))==="RIFF"&&String.fromCharCode(...b.slice(8,12))==="WEBP"):["GIF87a","GIF89a"].includes(String.fromCharCode(...b.slice(0,6)));
    if(!valid) return fail("Unsupported or invalid image file",415);
    const id=crypto.randomUUID();
    try{await env.MEDIA.put("posters/"+id,bytes,{httpMetadata:{contentType:mime}});return json({url:url.origin+"/api/posters/"+id},201)}
    catch{return fail("Could not save poster image",503)}
  }
  if(path==="/api/admin/movies" && request.method==="POST"){
    try{const m=await cleanMovie(await bodyJson(request),url.origin);const result=await env.DB.prepare("INSERT INTO movies(title,description,poster,embed) VALUES(?,?,?,?) RETURNING *").bind(m.title,m.description,m.poster,m.embed).first();return json(result,201)}
    catch(e){return fail(e.message)}
  }
  const movieMatch=path.match(/^\/api\/admin\/movies\/(\d+)$/);
  if(movieMatch && request.method==="PUT"){
    try{const m=await cleanMovie(await bodyJson(request),url.origin);const result=await env.DB.prepare("UPDATE movies SET title=?,description=?,poster=?,embed=?,updated_at=? WHERE id=? RETURNING *").bind(m.title,m.description,m.poster,m.embed,new Date().toISOString(),Number(movieMatch[1])).first();return result?json(result):fail("Movie not found",404)}
    catch(e){return fail(e.message)}
  }
  if(movieMatch && request.method==="DELETE"){
    const result=await env.DB.prepare("DELETE FROM movies WHERE id=?").bind(Number(movieMatch[1])).run();
    return result.meta.changes?json({ok:true}):fail("Movie not found",404);
  }
  return fail("Not found",404);
}
