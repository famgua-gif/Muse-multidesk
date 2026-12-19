'use strict';

// In-page collectors shared by the active webview ("Halaman ini") and the
// hidden per-account scan. Kept as source strings because Electron executes
// them inside the guest page, not in the main process.

const COLLECT_FN = `
function __mAbs(u){try{return new URL(u,location.href).href;}catch(e){return '';}}
function __mKind(u){
  if(/\\.(mp4|webm|mov|m4v|ogv|mkv)(\\?|#|$)/i.test(u))return 'video';
  if(/\\.(jpe?g|png|gif|webp|avif|bmp|heic)(\\?|#|$)/i.test(u))return 'image';
  return '';
}
function __mName(u){
  try{var p=new URL(u,location.href).pathname.split('/').pop()||'';p=decodeURIComponent(p);
  if(p&&p.length<96&&/\\.[a-z0-9]{2,5}$/i.test(p))return p;}catch(e){}
  return '';
}
function __mKeep(list,seen,u,kind,w,h){
  u=String(u||'').trim();
  if(!u||/^(javascript|about):/i.test(u))return;
  if(/^data:image\\/svg/i.test(u))return;
  if(!/^(https?:|blob:|data:)/i.test(u))u=__mAbs(u);
  if(!u||seen[u])return;
  if(/^data:image\\/svg/i.test(u))return;
  seen[u]=1;
  if(!kind)kind=__mKind(u)||'image';
  list.push({url:u,kind:kind,name:__mName(u),w:Math.round(w||0),h:Math.round(h||0)});
}
function __mFrom(n,list,seen,direct){
  if(!n||!n.tagName)return;
  var tag=n.tagName.toLowerCase();
  if(tag==='picture'){var im=n.querySelector('img');if(im)__mFrom(im,list,seen,direct);return;}
  if(tag==='img'){
    if(!direct&&((n.naturalWidth&&n.naturalWidth<120)||(n.width&&n.width<60)))return;
    var src=n.currentSrc||n.src||n.getAttribute('data-src')||n.getAttribute('src');
    __mKeep(list,seen,src,'image',n.naturalWidth,n.naturalHeight);
    var ss=n.getAttribute('srcset')||'';
    if(ss){var first=ss.split(',')[0].trim().split(/\\s+/)[0];if(first&&first!==src)__mKeep(list,seen,first,'image',n.naturalWidth,n.naturalHeight);}
  }else if(tag==='video'){
    __mKeep(list,seen,n.currentSrc||n.getAttribute('src'),'video',n.videoWidth,n.videoHeight);
    var vs=n.querySelectorAll('source');
    for(var i=0;i<vs.length;i++)__mKeep(list,seen,vs[i].src||vs[i].getAttribute('src'),'video',n.videoWidth,n.videoHeight);
  }else if(tag==='source'){
    var t=(n.type||'').toLowerCase();
    __mKeep(list,seen,n.src||n.getAttribute('src'),t.indexOf('video')===0?'video':'image',0,0);
  }else if(tag==='a'){
    var h=n.getAttribute('href')||'';
    var k=__mKind(h);
    if(k||n.hasAttribute('download'))__mKeep(list,seen,n.href||h,k||'image',0,0);
  }
}
function __mCollect(limit){
  var out=[],seen={};
  var nodes=document.querySelectorAll('video,img,source,a[href]');
  for(var i=0;i<nodes.length&&out.length<limit;i++){
    var n=nodes[i],tag=n.tagName.toLowerCase();
    var ow=n.offsetWidth||0,oh=n.offsetHeight||0;
    if(tag==='img'){
      if((ow<40&&oh<40)||(n.naturalWidth&&n.naturalWidth<120))continue;
    }else if(tag==='video'){
      if(!ow||!oh)continue;
    }else if(tag==='source'){
      var par=n.parentElement;
      if(par&&par.tagName.toLowerCase()==='video'&&(!par.offsetWidth||!par.offsetHeight))continue;
    }else{
      var h=n.getAttribute('href')||'';
      if(!__mKind(h)&&!n.hasAttribute('download'))continue;
      if(!ow&&!oh)continue;
    }
    __mFrom(n,out,seen,tag!=='img');
  }
  return out;
}
`;

// Current visible page: no scrolling, matches the mobile "Halaman ini" picker.
const MEDIA_SCAN_JS = `(function(){try{${COLLECT_FN}return __mCollect(80);}catch(e){return [];}})()`;

// Hidden-account scan: walk the scroll container down so lazy-loaded chat media
// mounts, merging unique URLs as we go. Leaves the page at the bottom; the
// hidden window is closed right after.
const MEDIA_SCAN_SCROLL_JS = `(async function(){
  try{
    ${COLLECT_FN}
    var sleep=function(ms){return new Promise(function(r){setTimeout(r,ms);});};
    var merged=[],seen={};
    function grab(){
      var list=__mCollect(150);
      for(var i=0;i<list.length;i++){
        var it=list[i];
        if(!it||!it.url||seen[it.url])continue;
        seen[it.url]=1;merged.push(it);
      }
    }
    grab();
    var scrollers=[];
    var all=document.querySelectorAll('main,section,div');
    for(var i=0;i<all.length;i++){
      var el=all[i];
      var st=getComputedStyle(el);
      var oy=(st.overflowY||'')+st.overflow;
      if(!/auto|scroll|overlay/i.test(oy))continue;
      if(el.scrollHeight>el.clientHeight+180&&el.clientHeight>160){
        scrollers.push({el:el,gap:el.scrollHeight-el.clientHeight});
      }
    }
    scrollers.sort(function(a,b){return b.gap-a.gap;});
    scrollers=scrollers.slice(0,2);
    var doc=document.scrollingElement||document.documentElement;
    var docScroll=doc&&doc.scrollHeight>window.innerHeight+180;
    for(var step=0;step<5;step++){
      var moved=false;
      for(var s=0;s<scrollers.length;s++){
        var e=scrollers[s].el;
        var before=e.scrollTop;
        e.scrollTop=Math.min(e.scrollHeight,e.scrollTop+Math.max(240,e.clientHeight*0.85));
        if(e.scrollTop!==before)moved=true;
      }
      if(docScroll){
        var db=window.scrollY||doc.scrollTop||0;
        window.scrollBy(0,Math.max(240,window.innerHeight*0.85));
        if((window.scrollY||doc.scrollTop||0)!==db)moved=true;
      }
      await sleep(650);
      grab();
      if(!moved&&step>0)break;
    }
    return merged.slice(0,200);
  }catch(e){return [];}
})()`;

// blob: URLs only resolve inside the owning page. Fetch there and hand the
// bytes back as base64 in one IPC result. 256 MB ceiling keeps a stray huge
// video from ballooning the renderer.
function blobGrabJs(url) {
  return `(async function(){
    try{
      var url=${JSON.stringify(String(url || ''))};
      var r=await fetch(url,{credentials:'include'});
      if(!r.ok)throw new Error('HTTP '+r.status);
      var buf=await r.arrayBuffer();
      if(buf.byteLength>268435456)throw new Error('Media terlalu besar (>256 MB)');
      var u8=new Uint8Array(buf);
      var s='';
      for(var i=0;i<u8.length;i+=0x8000){
        s+=String.fromCharCode.apply(null,u8.subarray(i,i+0x8000));
      }
      return {ok:true,data:btoa(s),type:r.headers.get('content-type')||''};
    }catch(e){return {ok:false,error:String(e&&e.message?e.message:e)};}
  })()`;
}

module.exports = { MEDIA_SCAN_JS, MEDIA_SCAN_SCROLL_JS, blobGrabJs };
