"use strict";
/* Extension points: add entries to TEMPO (BPM detectors), STRETCH (retiming methods), ENCODE (output formats). */
const $=s=>document.querySelector(s), sleep=()=>new Promise(r=>setTimeout(r)), clamp=x=>Math.max(-1,Math.min(1,x));
let ctx; const S={ref:null,tgt:null};

/* ---------- Tempo detection ---------- */
/* Shared front end: a curve of how sharply the sound changes (onset strength), about 100 samples per second. */
function onsetEnv(buf){
  const D=4,sr=buf.sampleRate/D,hop=Math.round(sr/100),fps=sr/hop,C=buf.numberOfChannels;
  const chs=[...Array(C)].map((_,i)=>buf.getChannelData(i)),M=Math.floor(buf.length/D),m=new Float32Array(M);
  for(let i=0;i<M;i++){let a=0;for(let c=0;c<C;c++)for(let k=0;k<D;k++)a+=chs[c][i*D+k];m[i]=a/(C*D);}
  const n=Math.floor(M/hop)-2; if(n<500) return null;
  const e=new Float32Array(n); let pa=0,pb=0;
  for(let i=0;i<n;i++){let a=0,b=0;for(let k=0;k<2*hop;k++){const x=m[i*hop+k],d=x-(k?m[i*hop+k-1]:0);a+=x*x;b+=d*d;}
   const la=Math.log(1+1e3*a/hop),lb=Math.log(1+3e4*b/hop);e[i]=Math.max(0,la-pa)+Math.max(0,lb-pb);pa=la;pb=lb;}
  const p=new Float64Array(n+1);for(let i=0;i<n;i++)p[i+1]=p[i]+e[i];
  for(let i=0;i<n;i++){const a=Math.max(0,i-50),b=Math.min(n,i+50);e[i]=Math.max(0,e[i]-(p[b]-p[a])/(b-a));}
  return{e,n,fps};
}
const TEMPO={
 // Autocorrelation of the onset curve at fractional lags, with a mild preference for ~120 BPM.
 autocorr(buf){
  const E=onsetEnv(buf);if(!E)return null;const{e,n,fps}=E;
  const ac=l=>{const li=Math.floor(l),f=l-li;let s=0,t=0;for(;t+li+1<n;t++)s+=e[t]*(e[t+li]*(1-f)+e[t+li+1]*f);return s/(n-li);};
  const sc=l=>{const bpm=60*fps/l;return(ac(l)+.5*ac(2*l))*Math.exp(-.5*(Math.log2(bpm/120)/.8)**2);};
  let best=-1,bl=0;
  for(let l=60*fps/200;l<=60*fps/60;l+=.25){const v=sc(l);if(v>best){best=v;bl=l;}}
  let fl=bl,fv=-1;
  for(let l=bl-.4;l<=bl+.4;l+=.02){const v=sc(l);if(v>fv){fv=v;fl=l;}}
  return{bpm:60*fps/fl};
 },
 // Beat grid: slides an evenly spaced pulse train over the onset curve and keeps the tempo and phase where the hits line up best.
 beatgrid(buf){
  const E=onsetEnv(buf);if(!E)return null;const{e,n,fps}=E;
  const comb=b=>{const per=60*fps/b;let best=0;
   for(let ph=0;ph<per;ph+=.5){let s=0,k=0;for(let t=ph;t<n-2;t+=per,k++){const i=Math.floor(t),f=t-i;s+=e[i]*(1-f)+e[i+1]*f;}if(k&&s/k>best)best=s/k;}
   return best;};
  const sc=b=>comb(b)*Math.exp(-.5*(Math.log2(b/120)/.8)**2);
  let best=-1,bb=120;
  for(let b=60;b<=200;b+=.25){const v=sc(b);if(v>best){best=v;bb=b;}}
  let fb=bb,fv=-1;
  for(let b=bb-.5;b<=bb+.5;b+=.05){const v=sc(b);if(v>fv){fv=v;fb=b;}}
  return{bpm:fb};
 }
};
const TLABEL={autocorr:"Autocorrelation",beatgrid:"Beat grid"};

/* ---------- Retiming: s > 1 makes the audio faster/shorter ---------- */
const STRETCH={
 // WSOLA: keeps pitch. Alignment is searched on a decimated mono mix and shared by all channels.
 async wsola(buf,s,prog){
  const sr=buf.sampleRate,N=buf.length,C=buf.numberOfChannels,D=8,W=Math.round(sr*.046/16)*16,Hs=W/2,Ha=Hs*s;
  const Wd=W/D,Hd=Hs/D,Dd=Math.round(sr*.015/D),chs=[...Array(C)].map((_,i)=>buf.getChannelData(i));
  const Nd=Math.floor(N/D),md=new Float32Array(Nd+3*Wd);
  for(let i=0;i<Nd;i++){let a=0;for(let c=0;c<C;c++)for(let k=0;k<D;k++)a+=chs[c][i*D+k];md[i]=a/(C*D);}
  const win=Float32Array.from({length:W},(_,n)=>.5-.5*Math.cos(2*Math.PI*n/W));
  const out=chs.map(()=>new Float32Array(Math.ceil(N/s)+2*W));
  const put=(o,pos)=>{for(let c=0;c<C;c++){const src=chs[c],dst=out[c];for(let n=0;n<W&&pos+n<N;n++)dst[o+n]+=win[n]*src[pos+n];}};
  let pd=0; put(0,0);
  for(let i=1;;i++){
   const nom=Math.round(i*Ha/D); if(nom*D>=N)break;
   const t=pd+Hd; let best=-Infinity,bp=nom;
   for(let c=Math.max(0,nom-Dd);c<=nom+Dd;c++){let dot=0,en=1e-9;for(let k=0;k<Wd;k++){const b=md[c+k];dot+=md[t+k]*b;en+=b*b;}
    const v=dot/Math.sqrt(en);if(v>best){best=v;bp=c;}}
   pd=bp;put(i*Hs,pd*D);
   if(i%48===0){prog(i*Ha/N);await sleep();}
  }
  const L=Math.round(N/s);return out.map(a=>a.subarray(0,L));
 },
 // Plain resampling: tempo and pitch change together.
 async resample(buf,s){
  const N=buf.length,L=Math.floor(N/s);
  return[...Array(buf.numberOfChannels)].map((_,c)=>{const x=buf.getChannelData(c),o=new Float32Array(L);
   for(let i=0;i<L;i++){const p=i*s,j=Math.floor(p),f=p-j;o[i]=x[j]*(1-f)+(x[j+1]||0)*f;}return o;});
 }
};

/* ---------- Output formats ---------- */
function wav(chs,sr,bits){
 const C=chs.length,N=chs[0].length,B=bits/8,fl=bits===32,dv=new DataView(new ArrayBuffer(44+N*C*B));
 const str=(o,t)=>[...t].forEach((ch,i)=>dv.setUint8(o+i,ch.charCodeAt(0)));
 str(0,"RIFF");dv.setUint32(4,36+N*C*B,true);str(8,"WAVEfmt ");dv.setUint32(16,16,true);dv.setUint16(20,fl?3:1,true);
 dv.setUint16(22,C,true);dv.setUint32(24,sr,true);dv.setUint32(28,sr*C*B,true);dv.setUint16(32,C*B,true);dv.setUint16(34,bits,true);
 str(36,"data");dv.setUint32(40,N*C*B,true);
 let o=44;for(let i=0;i<N;i++)for(let c=0;c<C;c++){const x=chs[c][i];if(fl)dv.setFloat32(o,x,true);else{const y=clamp(x);dv.setInt16(o,y<0?y*32768:y*32767,true);}o+=B;}
 return new Blob([dv],{type:"audio/wav"});
}
async function mp3(chs,sr){
 if(!window.lamejs)await new Promise((ok,no)=>{const s=document.createElement("script");s.src='vendor/lame.min.js';
  s.onload=ok;s.onerror=()=>no(new Error("The MP3 encoder couldn’t load. Choose WAV instead."));document.head.append(s);});
 const enc=new lamejs.Mp3Encoder(chs.length,sr,192),q=a=>Int16Array.from(a,x=>clamp(x)*32767),L=q(chs[0]),R=chs[1]&&q(chs[1]),parts=[];
 for(let i=0;i<L.length;i+=1152){const b=R?enc.encodeBuffer(L.subarray(i,i+1152),R.subarray(i,i+1152)):enc.encodeBuffer(L.subarray(i,i+1152));
  if(b.length)parts.push(b);if(i%(1152*300)===0)await sleep();}
 parts.push(enc.flush());return new Blob(parts,{type:"audio/mpeg"});
}
const ENCODE={
 wav16:{label:"WAV, 16-bit",ext:"wav",enc:(c,r)=>wav(c,r,16)},
 wav32:{label:"WAV, 32-bit float",ext:"wav",enc:(c,r)=>wav(c,r,32)},
 mp3:{label:"MP3, 192 kbps",ext:"mp3",enc:mp3}
};
$("#fmt").innerHTML=Object.entries(ENCODE).map(([k,v])=>`<option value="${k}">${v.label}</option>`).join("");
$("#tm").innerHTML=Object.keys(TEMPO).map(k=>`<option value="${k}">${TLABEL[k]||k}</option>`).join("");
// Switching the method re-detects any file that is already loaded (this replaces BPM values you typed in).
$("#tm").onchange=async()=>{
 for(const id of ["ref","tgt"]){const x=S[id];if(!x)continue;
  const st=document.querySelector("#"+id+" .st");st.textContent="Detecting tempo…";await sleep();
  const est=TEMPO[$("#tm").value](x.buf);
  if(est){x.bpm=est.bpm;document.querySelector("#"+id+" input[type=number]").value=x.bpm.toFixed(2);}
  st.textContent=est?`Re-detected with ${$("#tm").selectedOptions[0].text}. Check the BPM below.`:"Too short to detect a tempo. Enter the BPM yourself.";}
};

/* ---------- UI ---------- */
for(const [id,t,h] of [["ref","Reference","Tempo to match"],["tgt","Target","Gets retimed"]]){
 $("#cards").insertAdjacentHTML("beforeend",`<section class="card" id="${id}"><h2>${t}<small>${h}</small></h2>
 <label class="drop"><input type="file" accept="audio/*,.mp3,.wav"><span>Drop an audio file or choose one</span></label>
 <div class="st"></div>
 <div class="info" hidden><div class="nm"></div><audio controls></audio>
  <div class="bpm"><button data-m="0.5" title="Half speed reading">½</button><input type="number" min="30" max="300" step="0.01" aria-label="${t} BPM"><span>BPM</span><button data-m="2" title="Double speed reading">×2</button></div></div></section>`);
 const el=$("#"+id),drop=el.querySelector(".drop"),inp=el.querySelector("input[type=file]"),num=el.querySelector("input[type=number]");
 inp.onchange=()=>inp.files[0]&&load(id,inp.files[0]);
 drop.ondragover=e=>{e.preventDefault();drop.classList.add("over");};
 drop.ondragleave=()=>drop.classList.remove("over");
 drop.ondrop=e=>{e.preventDefault();drop.classList.remove("over");e.dataTransfer.files[0]&&load(id,e.dataTransfer.files[0]);};
 num.oninput=()=>{const v=parseFloat(num.value);if(S[id]&&v>0){S[id].bpm=v;sync();}};
 el.querySelectorAll("button").forEach(b=>b.onclick=()=>{if(!S[id])return;S[id].bpm*=+b.dataset.m;num.value=S[id].bpm.toFixed(2);sync();});
}
function sync(){$("#run").disabled=!(S.ref&&S.tgt);}
async function load(id,file){
 const el=$("#"+id),st=el.querySelector(".st");S[id]=null;sync();el.querySelector(".info").hidden=true;
 try{
  st.textContent="Decoding…";await sleep();
  ctx=ctx||new(window.AudioContext||window.webkitAudioContext)();
  const buf=await ctx.decodeAudioData(await file.arrayBuffer());
  st.textContent="Detecting tempo…";await sleep();
  const est=TEMPO[$("#tm").value](buf);
  S[id]={file,buf,bpm:est?est.bpm:120};
  el.querySelector(".nm").textContent=file.name;
  const a=el.querySelector("audio");a.src=URL.createObjectURL(file);
  el.querySelector("input[type=number]").value=S[id].bpm.toFixed(2);
  el.querySelector(".info").hidden=false;
  st.textContent=est?`${Math.floor(buf.duration/60)}:${String(Math.round(buf.duration%60)).padStart(2,"0")} long. Check the BPM below.`:"Too short to detect a tempo. Enter the BPM yourself.";
  sync();
 }catch(err){st.textContent="This file couldn’t be read as audio. Try an MP3 or WAV.";}
}
$("#run").onclick=async()=>{
 const{ref,tgt}=S,s=ref.bpm/tgt.bpm,btn=$("#run"),pg=$("#pg");
 btn.disabled=true;pg.hidden=false;pg.value=0;$("#res").hidden=true;
 try{
  const chs=await STRETCH[$("#mode").value](tgt.buf,s,p=>pg.value=Math.min(1,p)*.9);
  const f=ENCODE[$("#fmt").value],blob=await f.enc(chs,tgt.buf.sampleRate);
  const url=URL.createObjectURL(blob),dl=$("#dl");
  if(dl.dataset.u)URL.revokeObjectURL(dl.dataset.u);dl.dataset.u=url;
  $("#out").src=url;dl.href=url;
  dl.download=`${tgt.file.name.replace(/\.[^.]+$/,"")} (${ref.bpm.toFixed(1)} BPM).${f.ext}`;
  $("#sum").innerHTML=`<i>${tgt.bpm.toFixed(1)}</i> → <b>${ref.bpm.toFixed(1)}</b> BPM <span style="font-size:1rem;color:var(--mut);font-weight:400">(×${s.toFixed(3)}, ${s>1?"faster":"slower"})</span>`;
  $("#warn").textContent=(s<.75||s>1.33)?"This is a large change, so expect some audible artifacts.":"";
  $("#res").hidden=false;
 }catch(err){alert(err.message||"Something went wrong while processing.");}
 pg.hidden=true;btn.disabled=false;
};

/* ---------- Tabs (the hash is #tempo or #detect) ---------- */
const TABS=['tempo','detect','melody'];
function showTab(){const h=location.hash.slice(1),t=TABS.includes(h)?h:'tempo';for(const x of TABS){$('#tab-'+x).hidden=x!==t;$('#t-'+x).setAttribute('aria-selected',x===t);}}
for(const x of TABS)$('#t-'+x).onclick=()=>{location.hash=x;showTab();};
addEventListener('hashchange',showTab);showTab();

/* ---------- Music Detection ---------- */
const getCtx=()=>ctx=ctx||new(window.AudioContext||window.webkitAudioContext)();
const esc=s=>s.replace(/[&<>]/g,c=>c==='&'?'&amp;':c==='<'?'&lt;':'&gt;');
const ASP=['Melody','Harmony','Timbre','Percussion'],ZT=5; // an aspect counts as a match when its z-score reaches ZT
let LIB=[];
const DB={ // library fingerprints are kept in IndexedDB so they survive a reload; failures are ignored
 open:()=>new Promise((ok,no)=>{const r=indexedDB.open('musiclab',1);r.onupgradeneeded=()=>r.result.createObjectStore('songs',{keyPath:'name'});r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);}),
 async all(){try{const d=await this.open();return await new Promise(ok=>{const q=d.transaction('songs').objectStore('songs').getAll();q.onsuccess=()=>ok(q.result);q.onerror=()=>ok([]);});}catch(e){return[];}},
 async put(x){try{(await this.open()).transaction('songs','readwrite').objectStore('songs').put(x);}catch(e){}},
 async del(n){try{(await this.open()).transaction('songs','readwrite').objectStore('songs').delete(n);}catch(e){}}
};

function fft(re,im){
 const n=re.length;
 for(let i=1,j=0;i<n;i++){let b=n>>1;for(;j&b;b>>=1)j^=b;j^=b;if(i<j){[re[i],re[j]]=[re[j],re[i]];[im[i],im[j]]=[im[j],im[i]];}}
 for(let len=2;len<=n;len<<=1){const a=-2*Math.PI/len,wr=Math.cos(a),wi=Math.sin(a),h=len>>1;
  for(let i=0;i<n;i+=len){let cr=1,ci=0;for(let k=0;k<h;k++){const u=i+k,v=u+h,xr=re[v]*cr-im[v]*ci,xi=re[v]*ci+im[v]*cr;re[v]=re[u]-xr;im[v]=im[u]-xi;re[u]+=xr;im[u]+=xi;const t=cr*wr-ci*wi;ci=cr*wi+ci*wr;cr=t;}}}
}

// Fingerprint: 20 frames/s of spectrum, pooled to 5/s for pitch and timbre vectors, plus a 20/s onset curve for percussion.
async function fingerprint(buf,maxSec=1e9){
 const D=Math.max(1,Math.round(buf.sampleRate/11025)),sr=buf.sampleRate/D,N=2048,H=Math.round(sr/20),C=buf.numberOfChannels;
 const M=Math.min(Math.floor(buf.length/D),Math.floor(maxSec*sr)),m=new Float32Array(M),chs=[...Array(C)].map((_,i)=>buf.getChannelData(i));
 for(let i=0;i<M;i++){let a=0;for(let c=0;c<C;c++)for(let k=0;k<D;k++)a+=chs[c][i*D+k];m[i]=a/(C*D);}
 const nf=Math.floor((M-N)/H)+1,n5=Math.floor(nf/4);if(n5<10)throw new Error('short');
 const win=Float32Array.from({length:N},(_,n)=>.5-.5*Math.cos(2*Math.PI*n/N));
 const pc=new Int8Array(N/2+1),bd=new Int8Array(N/2+1).fill(-1);
 for(let k=1;k<=N/2;k++){const f=k*sr/N;pc[k]=((Math.round(12*Math.log2(f/440)+69)%12)+12)%12;if(f>=100&&f<5000)bd[k]=Math.min(7,Math.floor(8*Math.log(f/100)/Math.log(50)));}
 const mel=new Float32Array(n5*12),har=new Float32Array(n5*12),tim=new Float32Array(n5*8),ons=new Float32Array(nf);
 const re=new Float32Array(N),im=new Float32Array(N),prev=new Float32Array(N/2+1),fm=new Float32Array(12),fh=new Float32Array(12),fb=new Float32Array(8);
 const bin=f=>Math.round(f*N/sr),k100=bin(100),k250=bin(250),k2000=Math.min(N/2,bin(2000));
 for(let f=0;f<nf;f++){
  for(let i=0;i<N;i++){re[i]=m[f*H+i]*win[i];im[i]=0;}
  fft(re,im);fm.fill(0);fh.fill(0);fb.fill(0);let fl=0;
  for(let k=1;k<=N/2;k++){const a=Math.sqrt(re[k]*re[k]+im[k]*im[k]),l=Math.log(1+100*a);
   if(k>=k250&&k<=k2000)fm[pc[k]]+=a;
   if(k>=k100&&k<=k2000)fh[pc[k]]+=a;
   if(bd[k]>=0)fb[bd[k]]+=a*a;
   fl+=Math.max(0,l-prev[k]);prev[k]=l;}
  ons[f]=fl;
  const g=f>>2;
  if(g<n5){const mx=Math.max(...fm)+1e-9;for(let j=0;j<12;j++){mel[g*12+j]+=(fm[j]/mx)**3;har[g*12+j]+=fh[j];}for(let j=0;j<8;j++)tim[g*8+j]+=Math.log(1e-6+fb[j]);}
  if(f%100===0)await sleep();
 }
 const norm=(A,d)=>{for(let g=0;g<n5;g++){let mu=0;for(let j=0;j<d;j++)mu+=A[g*d+j];mu/=d;let s=0;for(let j=0;j<d;j++){A[g*d+j]-=mu;s+=A[g*d+j]**2;}s=Math.sqrt(s)||1;for(let j=0;j<d;j++)A[g*d+j]/=s;}};
 norm(mel,12);norm(har,12);norm(tim,8);
 return{n5,mel,har,tim,ons,dur:buf.duration};
}

// Slide the clip along a song. Pitch aspects try all 12 transpositions; percussion allows a small timing wobble.
// Each aspect is scored as a z-score against how it compares at every other position, so scores are comparable.
function match(Q,T){
 const qn=Math.min(Q.n5,T.n5),no=T.n5-qn+1;
 const dot=(A,B,d,o,k)=>{let s=0;for(let i=0;i<qn;i++)for(let j=0;j<d;j++)s+=A[i*d+j]*B[(o+i)*d+(j+k)%d];return s/qn;};
 const zs=x=>{let m=0,v=0;for(const a of x)m+=a;m/=x.length;for(const a of x)v+=(a-m)**2;return[m,Math.sqrt(v/x.length)+1e-9];};
 const mel=new Float32Array(12*no),har=new Float32Array(12*no),tim=new Float32Array(no),per=new Float32Array(no);
 const qo=Q.ons.subarray(0,qn*4),L=qo.length,[qm,qs]=zs(qo);
 for(let o=0;o<no;o++){
  for(let k=0;k<12;k++){mel[k*no+o]=dot(Q.mel,T.mel,12,o,k);har[k*no+o]=dot(Q.har,T.har,12,o,k);}
  tim[o]=dot(Q.tim,T.tim,8,o,0);
  let b=-1;
  for(let d=-2;d<=2;d++){const s0=o*4+d;if(s0<0||s0+L>T.ons.length)continue;const w=T.ons.subarray(s0,s0+L),[wm,ws]=zs(w);let r=0;for(let i=0;i<L;i++)r+=(qo[i]-qm)*(w[i]-wm);r/=L*qs*ws;if(r>b)b=r;}
  per[o]=b<=-1?0:b;
 }
 return{no,mel,har,tim,per};
}

// Choose a song’s best position from the aspect score arrays. st holds the mean and spread used to turn each aspect into a z-score,
// and w holds the weight of each aspect (melody, harmony, timbre, percussion).
// Classic: st comes from that song alone and all weights are equal.
// Focus: st is pooled over every position of every library song, and melody and harmony carry most of the weight.
const zstat=x=>{let m=0,v=0;for(const a of x)m+=a;m/=x.length;for(const a of x)v+=(a-m)**2;return[m,Math.sqrt(v/x.length)+1e-9];};
function pick(m,st,w){
 const{no,mel,har,tim,per}=m,sw=w[0]+w[1]+w[2]+w[3];
 let best=-Infinity,bk=0,bo=0;
 for(let o=0;o<no;o++)for(let k=0;k<12;k++){
  const z=(w[0]*(mel[k*no+o]-st[0][0])/st[0][1]+w[1]*(har[k*no+o]-st[1][0])/st[1][1]+w[2]*(tim[o]-st[2][0])/st[2][1]+w[3]*(per[o]-st[3][0])/st[3][1])/sw;
  if(z>best){best=z;bk=k;bo=o;}
 }
 const raw=[mel[bk*no+bo],har[bk*no+bo],tim[bo],per[bo]];
 return{score:best,bo,bk,raw,zz:raw.map((r,i)=>(r-st[i][0])/st[i][1])};
}
function poolStats(ms){
 return[0,1,2,3].map(i=>{let n=0,s=0,q=0;for(const m of ms)for(const v of[m.mel,m.har,m.tim,m.per][i]){n++;s+=v;q+=v*v;}const mu=s/n;return[mu,Math.sqrt(Math.max(0,q/n-mu*mu))+1e-9];});
}
function breakdown(res){
 const at=r=>{const p=r.bo*.2;return `${Math.floor(p/60)}:${String(Math.floor(p%60)).padStart(2,'0')}`;};
 return `<div style='overflow-x:auto'><table style='border-collapse:collapse;width:100%;font-size:.88rem;margin-top:8px'><tr style='text-align:left;color:var(--mut)'><th>Song</th><th>Melody</th><th>Harmony</th><th>Timbre</th><th>Percussion</th><th>At</th></tr>${res.map(r=>`<tr style='border-top:1px solid var(--bd)'><td>${esc(r.T.name)}</td>${r.zz.map(z=>`<td>${z.toFixed(1)}</td>`).join('')}<td>${at(r)}</td></tr>`).join('')}</table></div><p class='hint'>Every song’s z-scores at its best position, ranked by a score that weights melody and harmony most.</p>`;
}

function verdict(m){
 const set=ASP.filter((_,i)=>m.zz[i]>=ZT&&m.raw[i]>=(i===3?.2:.3)),has=n=>set.includes(n);
 const core=has('Melody')&&has('Percussion')?'Melody and percussion':has('Melody')?'Melody':has('Percussion')?'Percussion':'';
 const extra=set.filter(n=>n!=='Melody'&&n!=='Percussion').map(n=>n.toLowerCase());
 let text='Nothing stands out, so this is probably not a match.';
 if(core)text=`Most similar in: ${core}${extra.length?` (plus ${extra.join(' and ')})`:''}`;
 else if(set.length)text=`Neither melody nor percussion stands out. Matching: ${extra.join(' and ')}.`;
 return{set,text};
}

function renderRes(res){
 const top=res[0],V=verdict(top),pos=top.bo*.2,ts=`${Math.floor(pos/60)}:${String(Math.floor(pos%60)).padStart(2,'0')}`,tr=((-top.bk+6)%12+12)%12-6;
 $('#dres').innerHTML=`<div class='big'>${esc(top.T.name)}</div><p><b>${V.text}</b></p>
 <p class='hint'>Best alignment starts at ${ts} in the song${tr?`, with the clip about ${Math.abs(tr)} semitone${Math.abs(tr)>1?'s':''} ${tr>0?'higher':'lower'}`:''}.</p>
 ${ASP.map((n,i)=>`<div class='row${V.set.includes(n)?' on':''}'><span>${n}</span><div class='bar'><i style='width:${Math.max(2,Math.min(100,top.zz[i]*10))}%'></i></div><span>${top.raw[i].toFixed(2)}, z ${top.zz[i].toFixed(1)}</span></div>`).join('')}
 <p class='hint'>An aspect counts as a match when it stands out strongly (z of ${ZT} or more) from ${$('#rk').value==='focus'?'every position in every library song':'how that song compares everywhere else'}. These thresholds are rough, so treat them as a guide.</p>
 ${$('#rk').value==='focus'?breakdown(res):res.length>1?`<p class='hint'>Other songs: ${res.slice(1,4).map(r=>`${esc(r.T.name)} (z ${r.score.toFixed(1)})`).join('; ')}</p>`:''}`;
 $('#dres').hidden=false;
}

let lastQ=null;
async function useQuery(blob){
 lastQ=blob;
 const st=$('#qst');$('#dres').hidden=true;
 try{
  if(!LIB.length){st.textContent='Add at least one song to the library first.';return;}
  st.textContent='Analyzing the clip…';await sleep();
  const buf=await getCtx().decodeAudioData(await blob.arrayBuffer());
  if(buf.duration<5){st.textContent='That clip is too short. Use at least 5 seconds.';return;}
  $('#qa').src=URL.createObjectURL(blob);$('#qa').hidden=false;
  const Q=await fingerprint(buf,30),ms=[];
  for(const T of LIB){await sleep();if(T.n5>=Q.n5+10)ms.push({T,m:match(Q,T)});}
  if(!ms.length){st.textContent='Every song in the library is shorter than the clip.';return;}
  const focus=$('#rk').value==='focus',pool=focus&&poolStats(ms.map(x=>x.m));
  const res=ms.map(({T,m})=>({T,...pick(m,focus?pool:[m.mel,m.har,m.tim,m.per].map(zstat),focus?[.45,.45,.05,.05]:[1,1,1,1])}));
  res.sort((a,b)=>b.score-a.score);renderRes(res);
  st.textContent=`Compared with ${res.length} song${res.length>1?'s':''}.`;
 }catch(e){st.textContent='That clip couldn’t be read as audio. Try another file or recording.';}
}

function renderLib(){
 $('#libl').innerHTML=LIB.map((s,i)=>`<li><span>${esc(s.name)}</span><button data-i='${i}' aria-label='Remove song'>Remove</button></li>`).join('');
 $('#libst').textContent=LIB.length?`${LIB.length} song${LIB.length>1?'s':''} in the library.`:'No songs yet.';
}
$('#libl').onclick=e=>{const i=e.target.dataset.i;if(i===undefined)return;DB.del(LIB[i].name);LIB.splice(i,1);renderLib();};
$('#libf').onchange=async e=>{
 const bad=[];
 for(const f of e.target.files){
  try{$('#libst').textContent=`Analyzing ${f.name}…`;await sleep();
   const fp=await fingerprint(await getCtx().decodeAudioData(await f.arrayBuffer())),s={name:f.name,...fp};
   LIB=LIB.filter(x=>x.name!==s.name);LIB.push(s);DB.put(s);renderLib();
  }catch(err){bad.push(f.name);}
 }
 e.target.value='';renderLib();
 if(bad.length)$('#libst').textContent+=` Couldn’t read: ${bad.join(', ')}.`;
};
$('#qf').onchange=e=>{if(e.target.files[0])useQuery(e.target.files[0]);e.target.value='';};
let rc=null;
$('#rec').onclick=async()=>{
 if(rc){rc.stop();return;}
 try{
  const stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:false}}),chunks=[];
  rc=new MediaRecorder(stream);rc.ondataavailable=e=>chunks.push(e.data);
  const t0=Date.now(),tick=setInterval(()=>{const s=(Date.now()-t0)/1000;$('#rec').textContent=`■ Stop (${Math.floor(s)} s)`;if(s>=30)rc.stop();},250);
  rc.onstop=async()=>{clearInterval(tick);stream.getTracks().forEach(t=>t.stop());const blob=new Blob(chunks,{type:rc.mimeType});rc=null;$('#rec').textContent='● Record';await useQuery(blob);};
  rc.start();$('#rec').textContent='■ Stop (0 s)';$('#qst').textContent='Listening…';
 }catch(e){rc=null;$('#qst').textContent='The microphone isn’t available here. Import an audio clip instead, or open this page in its own browser tab and allow the microphone.';}
};
$('#rk').onchange=()=>{if(lastQ)useQuery(lastQ);}; // switching the ranking re-runs the last clip
DB.all().then(a=>{LIB=a;renderLib();});
/* ---------- Melody extraction ---------- */
// Tracks the most prominent pitch line (harmonic salience + Viterbi smoothing), then replays it on a synth.
const RANGES={mid:[150,900],low:[80,400],high:[300,1600]};
const NOTE_NAMES=['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
const noteName=m=>NOTE_NAMES[((Math.round(m)%12)+12)%12]+(Math.floor(Math.round(m)/12)-1);

async function extractMelody(m,sr,o,prog){
 const N=4096,hop=Math.round(sr/25),[lo,hi]=RANGES[o.range],step=20,H=8;
 const nb=Math.floor(1200*Math.log2(hi/lo)/step)+1,fr=Float32Array.from({length:nb},(_,i)=>lo*2**(i*step/1200));
 const nf=Math.floor((m.length-N)/hop)+1;if(nf<20)throw new Error('short');
 const win=Float32Array.from({length:N},(_,n)=>.5-.5*Math.cos(2*Math.PI*n/N));
 const re=new Float32Array(N),im=new Float32Array(N),mag=new Float32Array(N/2+2),binHz=sr/N;
 const tilt=Float32Array.from({length:N/2+2},(_,k)=>Math.pow(Math.max(k*binHz,100)/1000,o.tilt===undefined?.7:o.tilt));
 const sal=new Float32Array(nf*nb),en=new Float32Array(nf);
 for(let f=0;f<nf;f++){
  for(let i=0;i<N;i++){re[i]=m[f*hop+i]*win[i];im[i]=0;}
  fft(re,im);let e=0;
  for(let k=0;k<=N/2;k++){const a=Math.sqrt(re[k]*re[k]+im[k]*im[k]);mag[k]=Math.sqrt(a)*tilt[k];e+=a*a;}
  en[f]=e;
  for(let b=0;b<nb;b++){let s=0,w=1;for(let h=1;h<=H;h++,w*=.85){const x=Math.round(fr[b]*h/binHz);if(x>=N/2-1)break;s+=w*Math.max(mag[x-1],mag[x],mag[x+1]);}sal[f*nb+b]=s;}
  if(f%100===0){prog(f/nf*.5);await sleep();}
 }
 // Per-frame normalised salience, then the smoothest high-salience path (leaps up to 800 cents, small penalty per step).
 const sn=new Float32Array(nf*nb);
 for(let f=0;f<nf;f++){let mx=1e-9;for(let b=0;b<nb;b++)mx=Math.max(mx,sal[f*nb+b]);for(let b=0;b<nb;b++)sn[f*nb+b]=sal[f*nb+b]/mx;}
 const J=40,lam=.004,bp=new Int16Array(nf*nb);let Vp=Float32Array.from(sn.subarray(0,nb)),Vc=new Float32Array(nb);
 for(let f=1;f<nf;f++){
  let top=-1e9;
  for(let b=0;b<nb;b++){let best=-1e9,bi=b;for(let j=Math.max(0,b-J),je=Math.min(nb-1,b+J);j<=je;j++){const v=Vp[j]-lam*Math.abs(b-j);if(v>best){best=v;bi=j;}}
   Vc[b]=best+sn[f*nb+b];bp[f*nb+b]=bi;if(Vc[b]>top)top=Vc[b];}
  for(let b=0;b<nb;b++)Vc[b]-=top;
  [Vp,Vc]=[Vc,Vp];
  if(f%300===0){prog(.5+f/nf*.1);await sleep();}
 }
 let b=0;for(let j=1;j<nb;j++)if(Vp[j]>Vp[b])b=j;
 const path=new Int16Array(nf);for(let f=nf-1;f>=0;f--){path[f]=b;b=bp[f*nb+b];}
 // Voicing: keep frames where the tracked pitch is strong enough relative to the song's strong frames.
 const sp=Float32Array.from({length:nf},(_,f)=>sal[f*nb+path[f]]);
 const q=Float32Array.from(sp).sort()[Math.floor(.85*(nf-1))],thr=q*(.9-.7*o.sens);
 let maxE=0;for(const e of en)maxE=Math.max(maxE,e);
 const vo=Uint8Array.from(sp,(s,f)=>s>=thr&&en[f]>1e-4*maxE?1:0);
 const fix=(v)=>{for(let i=0;i<nf;){let j=i;while(j<nf&&vo[j]===vo[i])j++;if(vo[i]===v&&j-i<=2&&i>0&&j<nf)vo.fill(1-v,i,j);i=j;}};
 fix(0);fix(1);
 const midi=Float32Array.from(path,p=>69+12*Math.log2(fr[p]/440));
 const sm=Float32Array.from(midi,(_,f)=>{const w=[];for(let k=-2;k<=2;k++)w.push(midi[Math.min(nf-1,Math.max(0,f+k))]);return w.sort((a,c)=>a-c)[2];});
 return{midi:o.snap?sm.map(Math.round):sm,vo,hop,sr,nf};
}

// Replays the pitch track as one synth voice. wave: lead (two detuned saws), saw, square, triangle, sine.
async function synth(R,outSr,wave,snap,prog){
 const hopS=R.hop/R.sr*outSr,L=Math.ceil((R.nf+1)*hopS),out=new Float32Array(L);
 const aA=1-Math.exp(-1/(.005*outSr)),aR=1-Math.exp(-1/(.04*outSr));
 const pb=(t,d)=>t<d?(t/=d,t+t-t*t-1):t>1-d?(t=(t-1)/d,t*t+t+t+1):0;
 const osc=(w,p,d)=>w==='square'?(p<.5?1:-1)+pb(p,d)-pb((p+.5)%1,d):w==='triangle'?4*Math.abs(p-.5)-1:w==='sine'?Math.sin(6.2831853*p):2*p-1-pb(p,d);
 const lead=wave==='lead',c=lead?1.0035:1;
 let p1=0,p2=0,env=0,fq=440;
 for(let i=0;i<L;i++){
  const x=i/hopS,f0=Math.min(R.nf-1,Math.floor(x)),f1=Math.min(R.nf-1,f0+1),g=R.vo[f0];
  if(g){let m=R.midi[f0];if(!snap&&R.vo[f1])m+=(R.midi[f1]-m)*(x-f0);fq=440*2**((m-69)/12);}
  env+=((g?1:0)-env)*(g?aA:aR);
  if(env>1e-4){
   const d1=fq*c/outSr,d2=fq/c/outSr;p1=(p1+d1)%1;p2=(p2+d2)%1;
   out[i]=.35*env*(lead?.5*(osc('saw',p1,d1)+osc('saw',p2,d2)):osc(wave,p1,d1));
  }
  if(i%1000000===0){prog(i/L);await sleep();}
 }
 return out;
}

function roll(R){
 const c=$('#roll'),g=c.getContext('2d'),W=c.width,Hh=c.height;g.clearRect(0,0,W,Hh);
 let lo=127,hi=0,v=0,notes=0;
 for(let f=0;f<R.nf;f++)if(R.vo[f]){v++;lo=Math.min(lo,R.midi[f]);hi=Math.max(hi,R.midi[f]);if(!R.vo[f-1]||Math.round(R.midi[f])!==Math.round(R.midi[f-1]))notes++;}
 if(!v)return 'No clear melody found. Try another register or a higher sensitivity.';
 const a=lo-2,b=hi+2;g.fillStyle=getComputedStyle(document.documentElement).getPropertyValue('--tgt').trim()||'#d9480f';
 for(let f=0;f<R.nf;f++)if(R.vo[f]){const y=Hh-(R.midi[f]-a)/(b-a)*Hh;g.fillRect(f/R.nf*W,y-2,Math.max(2,W/R.nf+1),4);}
 return `${notes} notes from ${noteName(lo)} to ${noteName(hi)}, with a melody present in ${Math.round(100*v/R.nf)}% of the track.`;
}
let MA=null;
async function loadMelody(f){
 const st=$('#mst');MA=null;$('#mrun').disabled=true;$('#mres').hidden=true;
 try{
  st.textContent='Decoding…';await sleep();
  const buf=await getCtx().decodeAudioData(await f.arrayBuffer());
  MA={f,buf};$('#mnm').textContent=f.name;$('#moa').src=URL.createObjectURL(f);$('#minfo').hidden=false;
  st.textContent=`${Math.floor(buf.duration/60)}:${String(Math.round(buf.duration%60)).padStart(2,'0')} long.`;$('#mrun').disabled=false;
 }catch(e){st.textContent='That file couldn’t be read as audio.';}
}
$('#mf').onchange=e=>{if(e.target.files[0])loadMelody(e.target.files[0]);e.target.value='';};
{const d=$('#tab-melody .drop');d.ondragover=e=>{e.preventDefault();d.classList.add('over');};d.ondragleave=()=>d.classList.remove('over');
 d.ondrop=e=>{e.preventDefault();d.classList.remove('over');if(e.dataTransfer.files[0])loadMelody(e.dataTransfer.files[0]);};}
$('#mfmt').innerHTML=$('#fmt').innerHTML;
$('#mrun').onclick=async()=>{
 const pg=$('#mpg'),btn=$('#mrun'),buf=MA.buf,st=$('#mst');btn.disabled=true;pg.hidden=false;pg.value=0;$('#mres').hidden=true;st.textContent='Tracking the melody…';
 try{
  const D=Math.max(1,Math.round(buf.sampleRate/11025)),sr=buf.sampleRate/D,C=buf.numberOfChannels,M=Math.floor(buf.length/D),m=new Float32Array(M),chs=[...Array(C)].map((_,i)=>buf.getChannelData(i));
  for(let i=0;i<M;i++){let a=0;for(let c=0;c<C;c++)for(let k=0;k<D;k++)a+=chs[c][i*D+k];m[i]=a/(C*D);}
  const o={range:$('#mrange').value,sens:+$('#msens').value,snap:$('#msnap').checked,wave:$('#mwave').value};
  const R=await extractMelody(m,sr,o,p=>pg.value=p*.6);
  st.textContent='Playing it on a synth…';
  const out=await synth(R,buf.sampleRate,o.wave,o.snap,p=>pg.value=.6+p*.3);
  const f=ENCODE[$('#mfmt').value],blob=await f.enc([out],buf.sampleRate),dl=$('#mdl');
  if(dl.dataset.u)URL.revokeObjectURL(dl.dataset.u);dl.dataset.u=URL.createObjectURL(blob);
  $('#mout').src=dl.href=dl.dataset.u;dl.download=`${MA.f.name.replace(/\.[^.]+$/,'')} melody.${f.ext}`;
  $('#mstat').textContent=roll(R);$('#mres').hidden=false;st.textContent='Done.';
 }catch(e){st.textContent=e.message==='short'?'That audio is too short.':(e.message||'Something went wrong.');}
 pg.hidden=true;btn.disabled=false;
};
