import {analyzeFile} from './wav.mjs'
import {wavPath,hash} from './render.mjs'
import {timeline,visit,locate,interpolate,upperBound} from './timing.mjs'
import {referenceContext} from './reference.mjs'

const round=(x,n=2)=>Number(x.toFixed(n))
const cents=(a,b)=>1200*Math.log2(a/b)
const median=a=>a.length?a.toSorted((a,b)=>a-b)[a.length>>1]:null

// Short-time spectrum for local harmonic support. Frequency peaks are
// kept separate from periodicity: a strong overtone need not be the root.
function spectrum(window,rate){
  let size=1
  while(size<window.length*2) size*=2
  const x=new Float64Array(size),y=new Float64Array(size)
  for(let i=0;i<window.length;i++) x[i]=window[i]*(.5-.5*Math.cos(2*Math.PI*i/(window.length-1)))
  for(let i=1,j=0;i<size;i++){
    let bit=size>>1
    while(j&bit){j^=bit;bit>>=1}
    j^=bit
    if(i<j) [x[i],x[j]]=[x[j],x[i]]
  }
  for(let n=2;n<=size;n*=2){
    const c=Math.cos(-2*Math.PI/n),s=Math.sin(-2*Math.PI/n)
    for(let i=0;i<size;i+=n){
      let re=1,im=0
      for(let j=i;j<i+n/2;j++){
        const k=j+n/2,r=x[k]*re-y[k]*im,q=x[k]*im+y[k]*re
        x[k]=x[j]-r;y[k]=y[j]-q
        x[j]+=r;y[j]+=q
        const old=re
        re=re*c-im*s;im=im*c+old*s
      }
    }
  }
  const peaks=[]
  let total=0
  for(let i=1;i<size/2;i++){x[i]=x[i]**2+y[i]**2;total+=x[i]}
  for(let i=2;i<size/2-1;i++){
    if(x[i]>x[i-1]&&x[i]>=x[i+1]&&x[i]>total*.001){
      const delta=.5*(x[i-1]-x[i+1])/(x[i-1]-2*x[i]+x[i+1])
      peaks.push({hz:(i+delta)*rate/size,power:x[i]})
    }
  }
  return peaks.sort((a,b)=>b.power-a.power).slice(0,10)
}
function estimate(samples,rate,low,high){
  const mean=samples.reduce((sum,x)=>sum+x,0)/samples.length
  const w=Float64Array.from(samples,x=>x-mean)
  const db=round(10*Math.log10(1e-12+w.reduce((sum,x)=>sum+x*x,0)/w.length))
  const empty={db,hz:null,confidence:0}
  if(db<-62) return empty
  const peaks=spectrum(w,rate)
  if(!peaks.length) return empty
  empty.peaks=peaks.slice(0,3).map(p=>round(p.hz))
  const lo=Math.max(2,Math.floor(rate/high)),hi=Math.min(Math.floor(w.length*.45),Math.ceil(rate/low))
  const r=new Float64Array(hi+2)
  for(let t=lo-1;t<=hi+1;t++){
    let dot=0,norm=0
    for(let i=t;i<w.length;i++){
      const x=w[i],y=w[i-t]
      dot+=x*y
      norm+=x*x+y*y
    }
    r[t]=2*dot/(norm+1e-16)
  }
  let best
  const level=peaks.reduce((s,p)=>s+p.power,0)
  for(let t=lo;t<=hi;t++){
    if(r[t]<.6||r[t]<r[t-1]||r[t]<=r[t+1]) continue
    const shift=.5*(r[t-1]-r[t+1])/(r[t-1]-2*r[t]+r[t+1])
    const hz=rate/(t+shift)
    if(hz<low*.99||hz>high*1.01) continue
    let matched=0,root=0
    const partials=new Set()
    for(const p of peaks){
      const n=Math.round(p.hz/hz)
      if(n<1||n>12||Math.abs(p.hz-n*hz)>Math.max(9,n*hz*.023)) continue
      matched+=p.power
      if(n===1) root+=p.power
      partials.add(n)
    }
    if(root/level<.015&&(!partials.has(2)||!partials.has(3))) continue
    const support=matched/level
    const confidence=Math.min(1,Math.max(0,r[t])*support*(root/level<.015?.85:1))
    if(!best||confidence>best.confidence+.025) best={confidence,hz,partials:partials.size}
  }
  if(!best||best.confidence<.72) return empty
  return {...empty,hz:round(best.hz),confidence:round(best.confidence),harmonics:best.partials}
}

export function observations(input,{minHz=55,maxHz=1800,hopMs=20}={}){
  const {mono,rate,startMs,endMs}=input
  if(minHz>=maxHz||maxHz>rate*.45) throw Error('Check the pitch search limits and sample rate')
  const width=Math.min(mono.length,Math.ceil(Math.max(.064,3/minHz)*rate))
  const step=Math.max(1,Math.round(rate*hopMs/1000))
  const frames=[]
  for(let p=0;p+width<=mono.length;p+=step){
    const ms=Math.round(1000*(p+width/2)/rate)
    frames.push({ms,...estimate(mono.subarray(p,p+width),rate,minHz,maxHz)})
  }
  const pitched=frames.filter(f=>f.hz)
  const sounding=frames.filter(f=>f.db>-60)
  const confidence=round(pitched.reduce((s,f)=>s+f.confidence,0)/Math.max(1,sounding.length))
  const center=median(pitched.map(p=>p.hz))
  const stable=pitched.length>=2&&confidence>=.7
  const top=pitched.reduce((a,b)=>!a||a.hz<b.hz?b:a,null)
  const attack=input.candidates.map(x=>x.ms-startMs)
  if(frames[0]?.db>-60) attack.unshift(0)
  const gaps=attack.slice(1).map((x,i)=>x-attack[i])
  const typical=median(gaps)
  const consistent=typical&&gaps.length>=3&&gaps.filter(g=>Math.abs(g-typical)<typical*.25).length>=gaps.length*.7
  const summary={sha256:input.sha256,startMs,endMs,rmsDbFS:input.rmsDbFS,peakDbFS:input.peakDbFS,
    nearClipSamples:input.nearClipSamples,confidence,estimatedHz:stable?center:null,
    medianMidi:stable?round(69+12*Math.log2(center/440)):null,
    peakPitch:stable?{ms:top.ms,hz:top.hz,returnCents:round(cents(pitched.at(-1).hz,top.hz))}:null,
    voicedFraction:round(pitched.length/Math.max(1,frames.length)),
    peakFrequenciesHz:frames.length?frames.reduce((a,b)=>a.db>=b.db?a:b).peaks||[]:[],
    firstEnergyMs:sounding.length?Math.max(0,sounding[0].ms-Math.round(width*500/rate)):null,
    lastEnergyMs:sounding.length?Math.min(endMs-startMs,sounding.at(-1).ms+Math.round(width*500/rate)):null,
    risesMs:attack.slice(0,80),estimatedRiseRateHz:consistent?round(1000/typical):null,
    curve:frames.filter((_,i)=>i%Math.ceil(frames.length/100)===0).map(f=>[f.ms,f.hz,f.confidence])}
  return {summary,frames}
}

// Compact evidence for deciding *where* to listen. Work from the measured
// source window, before speed, channel selection or any transport conversion.
// Do not return the analysis signal or a dense pitch curve to the host.
export function reviewWindow(input){
  const {mono,rate,...measurement}=input
  const {summary,frames}=observations(input)
  const {confidence,estimatedHz,voicedFraction,peakFrequenciesHz}=summary
  const duration=input.endMs-input.startMs
  const review=[]
  let active
  for(const f of frames){
    if(f.db<=-60||f.confidence>=.8){active=undefined;continue}
    if(!active){
      active={startMs:Math.max(0,f.ms-40),endMs:f.ms}
      review.push(active)
    }
    active.endMs=Math.min(duration,f.ms+40)
  }
  const weak=input.rmsDbFS!==null&&input.rmsDbFS>-60&&frames.every(f=>f.db<input.rmsDbFS-12)
  if(weak) return {...measurement,sourceEvidence:{confidence:0,estimatedHz:null,voicedFraction:0,
    peakFrequenciesHz:[],reviewMs:[{startMs:0,endMs:duration}],totalReviewWindows:1,
    caution:'Weak mono signal in the pitch band. Check original audio and individual channels.'}}
  return {...measurement,sourceEvidence:{confidence,estimatedHz,voicedFraction,peakFrequenciesHz,
    reviewMs:review.slice(0,6),totalReviewWindows:review.length,
    caution:'One dominant pitch only. Review times are relative to the unprocessed window. Verify uncertain or layered parts in original.'}}
}

function align(left,right){
  const used=new Set(),lags=[],unmatched=[]
  for(const t of left){
    let k=-1,dist=91
    for(let i=0;i<right.length;i++){
      const d=Math.abs(right[i]-t)
      if(!used.has(i)&&d<dist){k=i;dist=d}
    }
    if(k<0) unmatched.push(t)
    else{used.add(k);lags.push(right[k]-t)}
  }
  return {matched:lags.length,medianLagMs:median(lags),leftOnlyMs:unmatched,rightOnlyMs:right.filter((_,i)=>!used.has(i))}
}

export function compareSignals(left,right,options={},score){
  const a=observations(left,options),b=observations(right,options)
  const grid=score?timeline(score):null
  const scoreStart=options.scoreStartMs??(grid&&options.startBar?grid[options.startBar-1]:0)
  if(grid&&(!Number.isFinite(scoreStart)||scoreStart>=grid.at(-1))) throw Error('Audio mapping starts outside score')
  const segments=[]
  let active
  for(let i=0;i<Math.min(a.frames.length,b.frames.length);i++){
    const l=a.frames[i],r=b.frames[i],ms=l.ms
    const diff=l.hz&&r.hz?cents(r.hz,l.hz):null
    const kind=diff!==null&&Math.abs(diff)>=60?'pitch':
      l.db>-45&&r.db<-65?'rightQuiet':r.db>-45&&l.db<-65?'leftQuiet':null
    if(!kind){active=undefined;continue}
    const mapped=options.playback?.at(ms)
    const bar=mapped?.playbackBar??(grid?grid.findIndex(t=>t>ms+scoreStart):null)
    if(!active||kind!==active.kind||active.bar!==bar){
      active={kind,bar,mapped,startMs:ms,diffs:[],confidence:0,left:[],right:[],frames:0}
      segments.push(active)
    }
    active.endMs=ms
    active.frames++
    if(diff!==null){
      active.diffs.push(diff)
      active.left.push(l.hz)
      active.right.push(r.hz)
      active.confidence+=Math.min(l.confidence,r.confidence)
    }
  }
  const issues=segments.filter(s=>s.frames>=2).map(s=>({
    kind:s.kind,startMs:s.startMs,endMs:s.endMs,
    ...(s.mapped??(s.bar>0?{bar:s.bar,offsetMs:round(scoreStart+s.startMs-grid[s.bar-1])}:{})),
    ...(s.diffs.length?{cents:round(median(s.diffs)),confidence:round(s.confidence/s.frames),
      leftHz:median(s.left),rightHz:median(s.right)}:{confidence:null})
  }))
  const A=a.summary,B=b.summary
  return {left:A,right:B,issues:issues.slice(0,80),totalIssues:issues.length,
    centsDelta:A.estimatedHz&&B.estimatedHz?round(cents(B.estimatedHz,A.estimatedHz)):null,
    levelDeltaDb:A.rmsDbFS===null||B.rmsDbFS===null?null:round(B.rmsDbFS-A.rmsDbFS),
    rises:align(A.risesMs,B.risesMs),
    note:'Window-relative ms. Deltas are right minus left. Curves show [ms, estimated Hz or null, confidence]. No source separation or automatic alignment. Pitch estimates assume one dominant periodic source. Check sustained differences by ear.'}
}

export function compareFiles(a,io,src){
  const inputs=[a.left,a.right].map(side=>analyzeFile(wavPath(side,io),
    {startMs:side.startMs,durationMs:a.durationMs,minGapMs:35,riseDb:5},false,{signal:true}))
  const lengths=inputs.map(x=>x.endMs-x.startMs)
  if(lengths.some(n=>n<Math.min(80,a.durationMs)||n<a.durationMs-2))
    throw Error('Audio window exceeds available audio. Shorten durationMs.')
  if(!src?.bytes||!/\.gp$/i.test(src.path))
    return compareSignals(inputs[0],inputs[1],a,src?.score??src)
  const ctx=referenceContext(src,io)
  const {rows,points,binding}=ctx
  const side=binding&&inputs.find(x=>x.sha256===binding.sha256)
  const position=a.playbackBar===undefined?{bar:a.startBar,occurrence:a.occurrence}:a
  const start=a.scoreStartMs??visit(rows,position).scoreMs
  function at(ms){
    let scoreMs=start+ms
    if(side){
      const mapped=interpolate(points,'timeMs',side.startMs+ms)
      if(!mapped) return
      scoreMs=locate(rows,'beat',mapped.value).scoreMs
    }
    const row=rows[upperBound(rows,'scoreMs',scoreMs)-1]
    if(!row||scoreMs>=row.scoreMs+row.durationMs) return
    const {bar,occurrence,playbackBar}=row
    return {bar,occurrence,playbackBar,offsetMs:round(scoreMs-row.scoreMs)}
  }
  const first=at(0)
  if(!first) throw Error('Audio mapping starts outside the score or reference coverage')
  if(side&&a.scoreStartMs!==undefined&&Math.abs(rows[first.playbackBar-1].scoreMs+first.offsetMs-a.scoreStartMs)>1)
    throw Error('Supplied WAV offset conflicts with scoreStartMs')
  if(side&&(a.startBar||a.occurrence||a.playbackBar)&&first.playbackBar!==visit(rows,position).playbackBar)
    throw Error('Supplied WAV offset conflicts with the selected playback visit')
  const result=compareSignals(inputs[0],inputs[1],{...a,playback:{at}})
  result.mapping={basis:side?'reference':'score',start:first,reference:ctx.summary,
    comparisonKey:hash(JSON.stringify([hash(src.bytes),binding?.mappingVersion,first,a.durationMs,
      ...inputs.map(x=>[x.sha256,x.startMs]),a.minHz,a.maxHz,a.hopMs]))}
  return result
}

// Rank only sufficiently voiced, aligned variants. A missing estimate is
// never treated as zero error or as proof that another technique is better.
export function pitchRanking(clips,reference,io){
  const shortest=Math.min(...clips.map(clip=>clip.endMs-clip.startMs))
  const length=Math.min(shortest,10000)
  const source=observations(reference).frames
  const rows=clips.map(clip=>{
    const signal=analyzeFile(wavPath({file:clip.file},io),
      {startMs:clip.startMs,durationMs:length},false,{signal:true,digest:false})
    const result=observations(signal).frames
    const distances=[]
    let relevant=0
    for(let i=0;i<Math.min(result.length,source.length);i++){
      const l=source[i],r=result[i]
      if(l.db<-60&&r.db<-60) continue
      relevant++
      if(l.hz&&r.hz&&Math.min(l.confidence,r.confidence)>=.8)
        distances.push(Math.abs(cents(l.hz,r.hz)))
    }
    const coverage=distances.length/Math.max(1,relevant)
    return {name:clip.ref,coverage:round(coverage),medianAbsoluteCents:
      distances.length>=3&&coverage>=.6?round(median(distances)):null}
  })
  const ranked=rows.filter(v=>v.medianAbsoluteCents!==null).sort((a,b)=>a.medianAbsoluteCents-b.medianAbsoluteCents)
  return {referenceSha256:reference.sha256,windowMs:length,ranked,unranked:rows.filter(v=>v.medianAbsoluteCents===null),
    note:'Aligned dominant pitch only. At least three confident frames and 60% coverage required. Compare tone and timing separately.'}
}
