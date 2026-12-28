import {writtenTicks} from './timing.mjs'

// Compare written time, not alphaTab's shortened grace and tuplet playback.
// Keep accumulated ticks unrounded until we emit each bar-relative interval.
const tick=x=>Math.round(x*1e6)/1e6
const linkedBar=note=>note?note.beat.voice.bar.index+1:undefined

export function* stringCollisions(st,bar){
  if(st.isPercussion||!st.tuning.length||!bar) return
  const strings=new Map()
  for(const [vi,voice] of bar.voices.entries()){
    if(voice.isEmpty) continue
    let end=0
    for(const [bi,beat] of voice.beats.entries()){
      const start=end
      end+=writtenTicks(beat)
      if(end<=start) continue
      for(const n of beat.notes){
        if(!(n.string>=1&&n.string<=st.tuning.length)) continue
        const string=st.tuning.length+1-n.string
        if(!strings.has(string)) strings.set(string,[])
        strings.get(string).push({voice:vi+1,beat:bi+1,fret:n.fret,startTick:tick(start),endTick:tick(end),
          tieFromBar:linkedBar(n.tieOrigin),tieToBar:linkedBar(n.tieDestination)})
      }
    }
  }
  for(const [string,notes] of strings){
    // At most one live note per voice on a string. A duplicate in a chord
    // still produces a finding before it replaces that voice's active note.
    const active=new Map()
    for(const note of notes.sort((a,b)=>a.startTick-b.startTick)){
      for(const [voice,other] of active){
        if(other.endTick<=note.startTick){active.delete(voice);continue}
        const occupants=voice<=note.voice?[other,note]:[note,other]
        yield {string,occupants,overlap:{startTick:note.startTick,endTick:Math.min(note.endTick,other.endTick)}}
      }
      active.set(note.voice,note)
    }
  }
}

export function collisionChanges(before,after,edits){
  const result={introduced:[],existing:[],resolved:[],counts:{introduced:0,existing:0,resolved:0},truncated:false}
  const record=(kind,issue)=>{
    result.counts[kind]++
    if(result[kind].length<32) result[kind].push(issue)
    else result.truncated=true
  }
  const targets=new Map()
  for(const {op,track,staff=1,bar} of edits){
    if(op==='setAutomation') continue
    const key=track+'/'+staff
    if(!targets.has(key)) targets.set(key,{track,staff,bars:new Set()})
    targets.get(key).bars.add(bar)
  }
  for(const {track,staff,bars} of targets.values()){
    const neighbors=new Set()
    for(const i of bars) for(const b of [i-1,i,i+1]) if(b>=1&&b<=before.masterBars.length) neighbors.add(b)
    for(const bar of neighbors){
      function* issues(score){
        const st=score.tracks[track-1].staves[staff-1]
        for(const hit of stringCollisions(st,st.bars[bar-1])){
          // Only include adjacent collisions involving a tie to an edited bar.
          if(!bars.has(bar)&&!hit.occupants.some(n=>bars.has(n.tieFromBar)||bars.has(n.tieToBar))) continue
          // Beat numbers can shift when splitting rests. A fret change on
          // the same voices, string and overlap onset is still the same issue.
          const key=[hit.string,hit.overlap.startTick,...hit.occupants.map(n=>n.voice)].join('/')
          yield [key,{code:'STRING_COLLISION',severity:'high',track,staff,bar,...hit}]
        }
      }
      const old=new Map(issues(before))
      for(const [key,issue] of issues(after)) record(old.delete(key)?'existing':'introduced',issue)
      for(const issue of old.values()) record('resolved',issue)
    }
  }
  return result
}
