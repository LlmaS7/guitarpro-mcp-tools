import {importer,exporter,model} from '@coderline/alphatab'
import {writtenTicks} from './timing.mjs'
import {beatInfo,noteInfo} from './techniques.mjs'
import {z} from 'zod'
import {label,meterSchema,tempoMapSchema} from './grid.mjs'
export const bar=z.string().trim().min(1).max(3000).regex(/^[^\\|<>"\x00-\x1f]+$/).describe('One alphaTex bar. Start with explicit :duration. Use fret.string, (chord), r for rest, {t} for tie. No pipes or directives.')
export const docSchema=z.strictObject({
  title:label,bpm:z.int().min(20).max(300),
  tempoMap:tempoMapSchema.optional(),
  meter:meterSchema,
  tracks:z.array(z.union([z.strictObject({
    type:z.literal('percussion').describe('Drums: numeric alphaTab articulations, e.g. :4 (36 38 42) r r r'),
    name:label,bars:z.array(bar).min(1).max(512)
  }),z.strictObject({
    name:label,program:z.int().min(0).max(127).default(25).describe('Zero-based GM program'),
    tuning:z.array(z.string().regex(/^[A-G]#?[0-8]$/)).max(8).default(['E4','B3','G3','D3','A2','E2']).describe('String 1 first. [] for pitched staff without tab'),
    capo:z.int().min(0).max(12).default(0),
    bars:z.array(bar).min(1).max(512)
  })])).min(1).max(8)
})
export const load=bytes=>importer.ScoreLoader.loadScoreFromBytes(bytes)
export function summary(s){
  return {title:s.title,artist:s.artist,bpm:s.tempo,bars:s.masterBars.length,
    tracks:s.tracks.map((t,i)=>({track:i+1,name:t.name,program:t.playbackInfo.program,
      percussion:t.staves.some(st=>st.isPercussion)||undefined,
      staves:t.staves.map(st=>({tuning:st.tuning,capo:st.capo,
        ...(!st.isPercussion&&st.tuning.length?{tuningLowToHigh:st.tuning.toReversed()}:{})}))}))}
}
function pitch(t,st,n){
  if(!st.isPercussion) return {midi:n.realValue}
  const index=n.percussionArticulation
  const art=t.percussionArticulations[index]
  return {midi:art?.outputMidiNumber??index,articulation:art?.id??index,drum:art?.elementType}
}
export function detail(s,start,count,track,extended=false){
  if(start>s.masterBars.length || track>s.tracks.length) throw Error('Bar or track outside score')
  const rows=[]
  for(const [i,b] of s.masterBars.entries()){
    if(i+1<start || i>=start-1+count) continue
    const row={bar:i+1,meter:[b.timeSignatureNumerator,b.timeSignatureDenominator],
      tempo:b.tempoAutomations.map(a=>[a.ratioPosition,a.value]),voices:[]}
    for(const [j,t] of s.tracks.entries()){
      if(track && track!==j+1) continue
      for(const [k,st] of t.staves.entries()){
        for(const [v,voice] of (st.bars[i]?.voices??[]).entries()){
          if(voice.isEmpty) continue
          row.voices.push({track:j+1,staff:k+1,voice:v+1,beats:voice.beats.map(d=>({
            ...(extended?beatInfo(d,st):{}),
            tick:d.playbackStart,ticks:d.playbackDuration,dynamic:d.dynamics,
            brush:d.brushType?{type:model.BrushType[d.brushType],ticks:d.brushDuration}:undefined,
            whammy:d.whammyBarPoints?.map(p=>[p.offset,p.value]),
            notes:d.notes.map(n=>({
              ...(extended?noteInfo(n):{}),...pitch(t,st,n),string:n.string>0?st.tuning.length+1-n.string:undefined,
              fret:n.fret>=0?n.fret:undefined,tie:n.isTieDestination||undefined,
              pm:n.isPalmMute||undefined,ring:n.isLetRing||undefined,
              dead:n.isDead||undefined,hammer:n.isHammerPullOrigin||undefined,
              slide:n.slideOutType||undefined,vibrato:n.vibrato||undefined,
              harmonic:n.harmonicType||undefined,accent:n.accentuated||undefined,
              bend:n.bendPoints?.map(p=>[p.offset,p.value])
            }))
          }))})
        }
      }
    }
    rows.push(row)
  }
  return rows
}
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
const midi=p=>12*(1+Number(p.at(-1)))+'C D EF G A B'.indexOf(p[0])+(p.includes('#')?1:0)
export function compile(raw){
  const doc=docSchema.parse(raw)
  const {title,bpm,meter,tracks,tempoMap}=doc
  if(tempoMap?.at(-1)?.bar>tracks[0].bars.length) throw Error('Tempo change outside score')
  const changes=new Map(tempoMap?.map(x=>[x.bar,x.bpm]))
  const lines=['\\title "'+title+'" \\tempo '+bpm+' .']
  for(const [ti,t] of tracks.entries()){
    if(t.bars.length!==tracks[0].bars.length) throw Error('Track '+(ti+1)+' bar count differs')
    if(t.capo && !t.tuning.length) throw Error('Capo requires strings')
    for(const [i,x] of t.bars.entries()){
      if(x.includes('//') || x.includes('/*')) throw Error('Inline comments are unsupported')
      if(!/^:(1|2|4|8|16|32|64)\s/.test(x)) throw Error('Track '+(ti+1)+' bar '+(i+1)+' needs explicit :duration')
    }
    if(t.type==='percussion') lines.push('\\track "'+t.name+'" \\instrument percussion .')
    else lines.push('\\track "'+t.name+'" \\instrument '+t.program+' \\tuning '+(t.tuning.length?'('+t.tuning.join(' ')+')':'none')+' \\capo '+t.capo+' .')
    const bars=t.bars.map((x,i)=>!ti&&changes.has(i+1)?'\\tempo '+changes.get(i+1)+' '+x:x)
    lines.push('\\ts '+meter.join(' ')+' '+bars.join(' | '))
  }
  const tex=lines.join('\n')
  let s
  try{s=importer.ScoreLoader.loadAlphaTex(tex)}catch(e){
    const errors=[e.lexerDiagnostics,e.parserDiagnostics,e.semanticDiagnostics].flatMap(b=>b?.items??[]).filter(d=>d.severity===2)
    const why=errors.slice(0,3).map(d=>{
      const line=d.start.line
      const measure=lines[line-1]?.slice(0,d.start.col-1).split('|').length
      return 'track '+Math.floor(line/2)+' bar '+measure+' AT'+d.code+' '+d.message
    }).join(', ')
    throw Error('alphaTex: '+(why||e.message).slice(0,450))
  }
  if(s.masterBars.length!==tracks[0].bars.length || s.tracks.length!==tracks.length || s.tempo!==bpm || s.title!==title)
    throw Error('Parsed structure differs from input')
  const ticks=3840*meter[0]/meter[1]
  if(tempoMap){
    const actual=s.masterBars.flatMap((b,i)=>b.tempoAutomations.map(a=>[i+1,a.ratioPosition,a.value,a.isLinear]))
    const expected=[[1,0,bpm,false],...tempoMap.map(x=>[x.bar,0,x.bpm,false])]
    if(!same(actual,expected)) throw Error('Conflicting tempo markings. Use only tempoMap for tempo changes.')
  }
  const warnings=[]
  for(const [i,t] of s.tracks.entries()){
    const st=t.staves[0],input=tracks[i]
    const drums=input.type==='percussion'
    if(st.isPercussion!==drums || t.name!==input.name || (!drums &&
      (!same(st.tuning,input.tuning.map(midi)) || st.capo!==input.capo || t.playbackInfo.program!==input.program)))
      throw Error('Track '+(i+1)+' tuning, capo, name or program was altered by the parser')
    let previousBeat
    for(const [j,b] of st.bars.entries()){
      const where='Track '+(i+1)+' bar '+(j+1)
      const beats=b.voices[0].beats
      const actual=beats.reduce((sum,d)=>sum+d.playbackDuration,0)
      const exact=beats.reduce((sum,b)=>sum+writtenTicks(b),0)
      if(actual!==ticks&&(!beats.some(b=>b.hasTuplet)||Math.abs(exact-ticks)>1e-6)) throw Error(where+' has '+actual+' ticks, expected '+ticks+' (960 per quarter)')
      const notes=beats.flatMap(d=>d.notes)
      if((input.bars[j].match(/\{[^}]*\bt\b[^}]*\}/g)??[]).length!==notes.filter(n=>n.isTieDestination&&n.tieOrigin).length)
        throw Error(where+' invalid tie')
      if(drums){
        const hits=input.bars[j].replace(/\{[^}]*\}/g,'').replace(/:\d+/g,'')
        const requested=(hits.match(/\d+/g)??[]).map(Number)
        if(!same(requested,notes.map(n=>pitch(t,st,n).articulation)))
          throw Error(where+' use numeric percussion articulations')
      }
      // alphaTab may silently replace a tied fret by the origin's fret.
      if(st.tuning.length){
        const requested=[...input.bars[j].matchAll(/(?:^|[\s(])(\d+)\.(\d+)(?=[\s){.]|$)/g)]
          .map(m=>Number(m[1])+'.'+Number(m[2])).sort()
        const parsed=notes.filter(n=>!n.isDead).map(n=>n.fret+'.'+(st.tuning.length+1-n.string)).sort()
        if(!same(requested,parsed) && !notes.some(n=>n.isDead))
          throw Error(where+' parser changed the requested fret/string. Use explicit fret.string even on ties.')
      }
      for(const d of beats){
        const strings=new Set()
        for(const n of d.notes){
          if(n.realValue<0||n.realValue>127 || n.fret>36 || (st.tuning.length && (n.string<1 || n.string>st.tuning.length || n.fret<0 || strings.has(n.string))))
            throw Error(where+' invalid string, fret, duplicate string or pitch')
          if(n.isTieDestination && (!previousBeat || n.tieOrigin?.beat!==previousBeat))
            throw Error(where+' tie must continue the previous beat')
          strings.add(n.string)
          if(n.fret+st.capo>24 && warnings.length<24) warnings.push(where+' check available frets')
        }
        previousBeat=d
      }
    }
  }
  const bytes=new exporter.Gp7Exporter().export(s)
  const back=load(bytes)
  if(!same(summary(s),summary(back))) throw Error('GP round trip changed metadata, tuning or program')
  const before=detail(s,1,s.masterBars.length),after=detail(back,1,s.masterBars.length)
  for(let i=0;i<before.length;i++){
    if(!same(before[i],after[i])) throw Error('GP round trip changed bar '+(i+1)+'; check effects or ties')
  }
  return {doc,tex,bytes,score:back,warnings}
}
