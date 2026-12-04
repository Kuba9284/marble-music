const fs=require('fs'),vm=require('vm');
const file=process.argv[2]||require('path').join(__dirname,'..','index.html'),XB=+(process.argv[3]||5); // usage: node tests/harness.js [index.html] [xb]. xb is 5.0 for a portrait iPhone 13 and for landscape; see calcCam
const SP=+(process.argv[4]||2);let fails=0; // 3rd arg: xb, 4th: marble speed (SPD)
const html=fs.readFileSync(file,'utf8');
const js=html.match(/<script>([\s\S]*)<\/script>/)[1];
new Function(js); console.log('syntax: ok');
const pre=js.slice(0,js.indexOf('/* ---------- scene ---------- */'));
const el={value:'all',checked:true,textContent:'',style:{}};
const ctx={document:{getElementById:()=>el},THREE:{Color:class{constructor(h){this.h=h}convertSRGBToLinear(){return this}}},setTimeout,console,Math,Float32Array,Float64Array,Promise};
vm.createContext(ctx);vm.runInContext(pre,ctx);

function demo(seed){ // same synth as the Demo button, seeded noise
  let a=seed;const rnd=()=>{a|=0;a=a+0x6D2B79F5|0;let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296};
  const sr=44100,d=new Float32Array(sr*36),sc=[0,3,5,7,10,12,15,17],sp=60/132/2;
  for(let n=0;n*sp<34;n++){const s=Math.floor(n*sp*sr),f=220*2**(sc[(n*5+(n>>3)*3)%8]/12)*(n%16<8?1:1.5);
    if(n%7!=3)for(let i=0;i<sr*.5;i++)d[s+i]+=Math.sin(6.283*f*i/sr)*Math.exp(-i/sr*7)*.25;
    if(n%4==0)for(let i=0;i<sr*.25;i++){const t=i/sr;d[s+i]+=Math.sin(6.283*(50*t+4*(1-Math.exp(-30*t))))*Math.exp(-t*9)*.7}
    if(n%2==1)for(let i=0;i<sr*.05;i++)d[s+i]+=(rnd()-.5)*Math.exp(-i/sr*90)*.2}
  return{sampleRate:sr,numberOfChannels:1,length:d.length,getChannelData:()=>d}}

const check=`(function(){
 const out={};
 out.pieces=ev.length-1;
 let mg=1e9;for(let i=2;i<ev.length;i++)mg=Math.min(mg,ev[i].t-ev[i-1].t);out.minGap=+mg.toFixed(3);
 const ty=[0,0,0,0];ev.forEach(e=>{if(!e.hide)ty[e.type]++});out.types=ty.join('/');
 out.hopFrac=+(segs.filter(s=>s.k==0).length/segs.length).toFixed(2);out.rails=rails.length;
 // piece overlap: ev pieces are drawn as rects; rebuild from ev
 const rects=[];for(const e of ev){if(e.hide)continue;const T=PADH[e.type]/2+R;rects.push({i:rects.length,cx:e.x-e.nx*T,cy:e.y-e.ny*T,th:e.th,w:PW[e.type],t:PADH[e.type]})}
 let ov=0;for(const p of rects)for(const q of rects){if(p.i>=q.i)continue;if(Math.hypot(p.cx-q.cx,p.cy-q.cy)>3)continue;for(let j=-2;j<=2;j++)if(sdBox(q,p.cx+Math.cos(p.th)*j*p.w/4,p.cy+Math.sin(p.th)*j*p.w/4)<0)ov++}
 out.pieceOverlaps=ov;
 // marble phasing
 const all=[];for(const e of ev){if(e.hide)continue;const T=PADH[e.type]/2+R;all.push({cx:e.x-e.nx*T,cy:e.y-e.ny*T,th:e.th,w:PW[e.type],t:PADH[e.type],hit:e.t})}
 for(const r of rails)all.push({cx:r.cx,cy:r.cy,th:r.th,w:r.w,t:r.t,hit:-9});
 let bad=0,deep=0,n=0,sgi=0,pk=0;const end=ev[ev.length-1].t;
 for(let T=-1.6;T<end;T+=.004){while(sgi+1<segs.length&&segs[sgi+1].t0<=T)sgi++;const g=segs[sgi],tau=T-g.t0;let x,y;
  if(g.k==0){x=g.x+g.vx*tau;y=g.y+g.vy*tau-.5*G*tau*tau}else{const sl=g.v0*tau+.5*g.a*tau*tau;x=g.x+g.tx*sl;y=g.y+g.ty*sl}
  pk=Math.max(pk,g.k==0?Math.hypot(g.vx,g.vy-G*tau):Math.abs(g.v0+g.a*tau));n++;for(const o of all){if(Math.abs(o.cy-y)>4)continue;if(Math.abs(T-o.hit)<.06)continue;{const d=sdBox(o,x,y);if(d<.22){bad++;if(d<0)deep++;break}}}}
 out.penetration=+(100*bad/n).toFixed(2)+'%';out.deep=+(100*deep/n).toFixed(2)+'%';
 out.maxAbsX=+Math.max(...ev.map(e=>Math.abs(e.x))).toFixed(2);
 let mf=0;for(let i=1;i<segs.length-1;i++)if(segs[i].k==0)mf=Math.max(mf,segs[i].t1-segs[i].t0);out.maxFreeFall=+mf.toFixed(2);out.peakSpeed=+pk.toFixed(1);
 return JSON.stringify(out)})()`.trim();

(async()=>{
 vm.runInContext('xb='+XB+';SPD='+SP,ctx);
 for(const seed of [1,2,3]){
  const buf=demo(seed);ctx.buf=buf;
  const r=await vm.runInContext('(async()=>{const on=await analyze(buf);build(on);return '+check+'})()',ctx);
  console.log('demo seed',seed,r);const o=JSON.parse(r);if(parseFloat(o.deep)>2||parseFloat(o.penetration)>12||o.pieceOverlaps||o.maxAbsX>XB+1||o.minGap<.36||o.maxFreeFall>(SP>=2?.55:1)){fails++;console.log('  FAIL: demo must have at most 2% deep clipping (marble centre inside a piece or rail), 12% grazes, 0 overlaps, min gap >= 0.36, stay in the corridor and have no free fall over 0.55 s')}
 }
 // stress: random onsets
 for(const seed of [11,12,13,14,15,16]){
  ctx.seed=seed;
  const r=vm.runInContext(`(()=>{const q=mul(seed),gaps=[.36,.4,.45,.5,.6,.75,1.1,1.8];let t=1,on=[];while(t<60){on.push({t,type:q()*3|0,a:.5+q()*.5,s:1});t+=gaps[q()*8|0]}build(on);return ${check}})()`,ctx);
  console.log('stress',seed,r);const o=JSON.parse(r);if(parseFloat(o.deep)>2.5||parseFloat(o.penetration)>12||o.pieceOverlaps||o.maxAbsX>XB+1.5||o.maxFreeFall>(SP>=2?.55:1)){fails++;console.log('  FAIL: stress deep clipping above 2.5%, grazes above 12%, overlapping pieces, pieces outside the corridor or a free fall over 0.55 s')}
 }
console.log(fails?'FAILED ('+fails+')':'all checks passed');process.exitCode=fails?1:0;
})().catch(e=>{console.error('HARNESS ERROR',e);process.exitCode=1});
