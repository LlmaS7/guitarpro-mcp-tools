import fs from 'node:fs'
import {isDeepStrictEqual} from 'node:util'
import {model} from '@coderline/alphatab'
import {hash,wavPath} from './render.mjs'
import {analyzeFile} from './wav.mjs'
import {compareFiles} from './audio-compare.mjs'
import {referenceContext} from './reference.mjs'
import {mappedPoint,coordinate,timeline,writtenTicks,positionShift} from './timing.mjs'
import {detail} from './score.mjs'
import {stringCollisions} from './collisions.mjs'

const where=(bar,track,staff,voice,beat)=>({bar,track,staff,voice,beat})
const priority={high:0,medium:1,low:2}
const checks=['structure','rhythm','playability','techniques','pitchEvidence','renderConsistency','integrity']
const rnd=x=>Math.round(x*10)/10

function alternatives(n,st,avoid,from,scale){
  if(n.harmonicType||n.isTieDestination||n.isDead||n.hasBend) return []
  const options=[]
  for(const [i,open] of st.tuning.entries()){
    const string=i+1,fret=n.realValue-open-st.capo+st.transpositionPitch
    if(fret<0||fret+st.capo>24||avoid.has(string)) continue
    options.push({string,fret,travelMm:rnd(positionShift(from,fret,st.capo,scale))})
  }
  return options.sort((a,b)=>a.travelMm-b.travelMm).slice(0,3)
}

function changesInArchive(src,other,io){
  if(![src,other].every(x=>x.path.toLowerCase().endsWith('.gp'))) return null
  const parts=file=>JSON.parse(io.gpif(file.bytes,{fingerprints:true}).toString())
  const a=parts(src),b=parts(other)
  return Object.fromEntries(Object.keys(a).map(k=>[k,isDeepStrictEqual(a[k],b[k])]))
}

export function compareArchive(src,other,io){
  return changesInArchive(src,other,io)
}

function verifyRender(file,scoreSha256,io){
  const wav=wavPath({file},io)
  const records=fs.readdirSync(io.output).filter(x=>/^\.gp-render-[a-f0-9]{64}\.json$/.test(x))
  for(const name of records){
    let record
    try{record=JSON.parse(io.read(io.output,name,8192))}catch{continue}
    if(record.file!==file||name!=='.gp-render-'+record.key+'.json') continue
    const actual=analyzeFile(wav,{durationMs:1})
    return {file,mode:record.mode,scoreMatches:scoreSha256===record.scoreSha256,
      audioMatches:actual.sha256===record.sha256,complete:actual.totalMs===record.durationMs,
      rseCopy:record.rseCopy,renderInputSha256:record.renderInputSha256,source:record.source}
  }
  return {file,unverified:true}
}

export function review(src,a,io,playOnly=false){
  const s=src.score
  const run=new Set(playOnly?['playability']:a.checks||checks)
  const start=a.startBar??1,end=a.endBar??s.masterBars.length,limit=a.limit??100
  if(start>end||end>s.masterBars.length||a.track>s.tracks.length) throw Error('Invalid track or bar range')
  const counts={high:0,medium:0,low:0}
  const groups={high:[],medium:[],low:[]},byCode={}
  let inspected=0,attacks=0
  const scale=a.scaleMm??648
  const add=(group,code,severity,at,message,facts={})=>{
    if(!run.has(group)) return
    counts[severity]++
    byCode[code]=(byCode[code]||0)+1
    if(groups[severity].length<limit)
      groups[severity].push({group,code,severity,...at,message,...facts})
  }
  const scoreSha256=hash(src.bytes)
  let times
  try{times=timeline(s)}catch{ /* non-linear scores: structural checks only */ }
  const result={scoreSha256,startBar:start,endBar:end,track:a.track,checks:[...run],scaleMm:scale,
    timing:times?'linear':'Non-linear score. No absolute travel times, alignment or repeat expansion.',
    caveat:'Review suggestions only. Movement depends on hand size, position, technique and the recording.'}
  if(src.bytes&&/\.gp$/i.test(src.path)&&!playOnly){
    try{
      const ctx=referenceContext(src,io)
      if(ctx.summary.status!=='none'||ctx.repeated){
        const visits=ctx.rows.filter(r=>r.bar>=start&&r.bar<=end)
        result.reference={...ctx.summary,visits:visits.slice(0,limit).map(r=>mappedPoint(ctx,coordinate(ctx.rows,r))),
          totalVisits:visits.length}
        if(ctx.repeated) result.timing='Unfolded reference visits. Movement review uses written order only.'
        if(ctx.summary.status==='unavailable') add('integrity','REFERENCE_UNAVAILABLE','medium',{},ctx.summary.reason)
      }
    }catch(e){result.timingLimitation=e.message}
  }
  const str=(st,n)=>st.tuning.length+1-n.string
  for(const [ti,t] of s.tracks.entries()){
    if(a.track&&a.track!==ti+1) continue
    for(const [si,st] of t.staves.entries()){
      const fretted=!st.isPercussion&&st.tuning.length>0
      if(playOnly&&!fretted) continue
      const last=new Map()
      for(let i=start-1;i<end;i++){
        const mb=s.masterBars[i],bar=st.bars[i]
        const expected=mb.calculateDuration()
        const rate=times?(times[i+1]-times[i])/expected:0
        const atBar=where(i+1,ti+1,si+1)
        if(!bar){add('structure','MISSING_BAR','high',atBar,'Staff has no bar here.');continue}
        if(run.has('structure')) for(const hit of stringCollisions(st,bar)){
          const {voice,beat,fret}=hit.occupants[1]
          const loc={...atBar,voice,beat,fret}
          if(times) loc.ms=rnd(times[i]+hit.overlap.startTick*rate)
          add('structure','STRING_COLLISION','high',loc,'Simultaneous notes use the same string.',hit)
        }
        for(const [vi,voice] of bar.voices.entries()){
          if(voice.isEmpty) continue
          let tick=0
          for(const [bi,beat] of voice.beats.entries()){
            const at=where(i+1,ti+1,si+1,vi+1,bi+1)
            const length=writtenTicks(beat),onset=times?times[i]+tick*rate:null
            if(times) at.ms=rnd(onset)
            const previous=last.get(vi)
            const seen=new Set(),notes=beat.notes.filter(n=>n.string>0)
            const live=notes.filter(n=>!n.isDead)
            const frets=live.filter(n=>n.fret>0&&!n.isLeftHandTapped).map(n=>n.fret)
            const low=Math.min(...frets),high=Math.max(...frets)
            if(beat.hasTuplet&&beat.tupletGroup&&!beat.tupletGroup.isFull&&beat.tupletGroup.beats[0]===beat)
              add('rhythm','TUPLET_INCOMPLETE','medium',at,'Check this tuplet group.',{ratio:[beat.tupletNumerator,beat.tupletDenominator]})
            if(beat.brushType&&(notes.length<2||beat.brushDuration>length))
              add('techniques','BRUSH_LENGTH','medium',at,'Check brush duration or string count.',{ticks:beat.brushDuration})
            if(beat.isTremolo&&rate){
              const interval=beat.tremoloPicking.getDurationAsTicks(beat.duration)*rate
              if(interval<42) add('techniques','TREM_RATE','medium',at,'Review the repeated-pick rate.',{intervalMs:rnd(interval)})
            }
            if(fretted&&frets.length){
              const span=positionShift(low,high,st.capo,scale)
              if(span>108||high-low>=6) add('playability','CHORD_REACH',span>145?'high':'medium',at,
                'Check chord span, an alternate string or a tapped note.',{low,high,spanMm:rnd(span)})
            }
            for(const n of beat.notes){
              inspected++
              if(!n.isTieDestination&&!n.isDead) attacks++
              const loc={...at}
              if(fretted){loc.string=str(st,n);loc.fret=n.fret}
              if(n.isTieDestination&&(!n.tieOrigin||n.tieOrigin.realValue!==n.realValue||
                 (fretted&&n.tieOrigin.string!==n.string)))
                add('structure','TIE_LINK','high',loc,'Check the tie origin, pitch and string.')
              if(n.isPalmMute&&n.isLetRing)
                add('techniques','MUTE_RING','medium',loc,'Palm mute and let ring overlap.')
              if(!fretted) continue
              const key=loc.string
              if(key<1||key>st.tuning.length||n.fret<0||n.fret+st.capo>36||n.realValue>127||n.realValue<0)
                add('structure','PITCH_RANGE','high',loc,'Note outside the playable tuning or pitch range.')
              else if(n.fret+st.capo>24) add('playability','HIGH_FRET','medium',loc,'Verify the number of frets.')
              seen.add(key)
              if(n.isHammerPullOrigin&&(!n.hammerPullDestination||n.hammerPullDestination.string!==n.string||
                 n.hammerPullDestination.fret===n.fret))
                add('techniques','LEGATO_TARGET','high',loc,'Missing, repeated or cross-string legato target.')
              if([model.SlideOutType.Legato,model.SlideOutType.Shift].includes(n.slideOutType)&&
                (!n.slideTarget||n.slideTarget.string!==n.string||n.slideTarget.fret===n.fret))
                add('techniques','SLIDE_TARGET','medium',loc,'Check slide destination.')
              if(n.harmonicType&&(!n.harmonicPitch||!n.harmonicValue||n.realValue>110))
                add('techniques','HARMONIC_NODE','high',loc,'Verify the harmonic node against playback.',{
                  type:model.HarmonicType[n.harmonicType],node:n.harmonicValue,frettedMidi:n.realValueWithoutHarmonic,
                  soundingMidi:n.harmonicPitch?n.realValue:null})
              if(n.hasBend){
                const max=Math.max(...n.bendPoints.map(p=>p.value))
                if(n.isDead||n.realValue+max/2>127||n.bendPoints.some((p,k)=>k>0&&p.offset<n.bendPoints[k-1].offset))
                  add('techniques','BEND_CONFLICT','high',loc,'Check the bend shape and note range.')
                if(max>=6&&length*rate>0&&length*rate<125)
                  add('playability','FAST_BEND','medium',loc,'Verify this fast wide bend.',{semitones:max/2,availableMs:rnd(length*rate)})
              }
            }

            if(live.length&&!beat.graceType){
              const attacked=live.filter(n=>!n.isTieDestination)
              const lead=attacked[0]
              if(lead&&previous&&times){
                const elapsed=onset-previous.onset
                const gap=Math.max(0,onset-previous.end)
                const linked=lead.slideOrigin||lead.hammerPullOrigin||beat.tap||lead.isLeftHandTapped
                const options=()=>alternatives(lead,st,seen,previous.pos,scale)
                const skip=Math.abs(str(st,lead)-previous.string)
                if(!linked&&elapsed<120&&skip>=3)
                  add('playability','FAST_STRING_SKIP','medium',at,'Check string skipping in the fast passage.',
                    {from:previous.string,to:str(st,lead),elapsedMs:rnd(elapsed),alternatives:options()})
                if(!linked&&previous.midi===lead.realValue&&elapsed<70&&previous.string===str(st,lead)&&!beat.isTremolo)
                  add('playability','RAPID_REPEAT','low',at,'Verify repeated attacks versus a tie or tremolo.',{elapsedMs:rnd(elapsed)})
                const distance=frets.length?positionShift(previous.pos,low,st.capo,scale):0
                const available=gap+Math.min(elapsed-gap,Math.max(35,(elapsed-gap)*.45))
                if(!linked&&distance>70&&distance/Math.max(35,available)>.8)
                  add('playability','FAST_SHIFT',distance/Math.max(35,available)>1.55?'high':'medium',at,
                    'Check release timing, a slide or a closer fingering.',{fromFret:previous.pos,toFret:low,
                      fromString:previous.string,toString:str(st,lead),estimatedTravelMm:rnd(distance),
                      elapsedMs:rnd(elapsed),restMs:rnd(gap),alternatives:options()})
              }
              if(lead) last.set(vi,{onset,end:onset+length*rate,pos:frets.length?low:0,string:str(st,lead),midi:lead.realValue})
              else if(previous) previous.end=onset+length*rate
            }
            tick+=length
          }
          if(!mb.isAnacrusis&&!mb.isFreeTime&&Math.abs(tick-expected)>1e-4)
            add('rhythm','VOICE_LENGTH',tick>expected?'high':'medium',{...atBar,voice:vi+1},
              'Voice length differs from the time signature.',{expectedTicks:expected,actualTicks:rnd(tick)})
        }
      }
    }
  }
  if(a.compareTo&&run.has('integrity')){
    const other=io.source(a.compareTo)
    const archive=changesInArchive(src,other,io)
    const tracks=[]
    for(let i=0;i<Math.max(s.tracks.length,other.score.tracks.length);i++){
      if(!s.tracks[i]||!other.score.tracks[i]||!isDeepStrictEqual(detail(s,1,s.masterBars.length,i+1,true),
         detail(other.score,1,other.score.masterBars.length,i+1,true))) tracks.push(i+1)
    }
    result.integrity={comparedTo:hash(other.bytes),unchanged:archive,changedTracks:tracks}
    if(archive) for(const [section,same] of Object.entries(archive)) if(!same)
      add('integrity','ARCHIVE_CHANGE','medium',{},'Review changes in GP8 settings or layout.',{section})
    if(a.track) for(const track of tracks) if(track!==a.track)
      add('integrity','OTHER_TRACK_CHANGED','medium',{track},'A different track also changed.')
  }
  if(a.renderFile&&run.has('renderConsistency')){
    const info=verifyRender(a.renderFile,scoreSha256,io)
    result.render=info
    if(!info.audioMatches||!info.scoreMatches||!info.complete)
      add('renderConsistency','UNVERIFIED_RENDER','high',{},'No intact full render for this exact score was proven.')
  }
  if(a.evidence&&run.has('pitchEvidence')&&!result.timingLimitation){
    const comparison=compareFiles({...a.evidence,startBar:start},io,src)
    result.evidence={mapping:comparison.mapping,centsDelta:comparison.centsDelta,levelDeltaDb:comparison.levelDeltaDb,
      rises:comparison.rises,leftSha256:comparison.left.sha256,rightSha256:comparison.right.sha256,
      confidence:[comparison.left.confidence,comparison.right.confidence],note:comparison.note}
    for(const item of comparison.issues){
      if(item.bar&&(item.bar<start||item.bar>end)) continue
      add('pitchEvidence',item.kind==='pitch'?'AUDIO_PITCH':'AUDIO_LEVEL',
        item.confidence>.88&&Math.abs(item.cents)>150?'high':'medium',{},
        'Listen to the supplied windows. Accompaniment or misalignment may explain this difference.',item)
    }
    if(Math.abs(comparison.rises.medianLagMs??0)>35)
      add('pitchEvidence','AUDIO_TIMING','medium',{},'Review energy-rise alignment.',{lagMs:comparison.rises.medianLagMs})
    if(comparison.left.confidence<.5||comparison.right.confidence<.5)
      add('pitchEvidence','LOW_PITCH_CONFIDENCE','low',{},'Insufficient periodic audio for reliable pitch comparison.')
  }
  result.unchecked=[['integrity',a.compareTo],['renderConsistency',a.renderFile],['pitchEvidence',result.evidence]]
    .filter(([k,data])=>run.has(k)&&!data).map(([k])=>k)
  const issues=Object.values(groups).flat().sort((a,b)=>priority[a.severity]-priority[b.severity]||
    (b.confidence??1)-(a.confidence??1)||(a.bar||0)-(b.bar||0)).slice(0,limit)
  const total=counts.high+counts.medium+counts.low
  return {...result,inspected,attacks,total,counts,byCode,issues,truncated:total>issues.length}
}
