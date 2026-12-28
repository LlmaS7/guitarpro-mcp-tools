export function timeline(score){
  const boundaries=[0]
  let tempo=score.tempo
  for(const bar of score.masterBars){
    if(bar.isRepeatStart||bar.isRepeatEnd||bar.alternateEndings||bar.isAnacrusis||bar.isFreeTime||
       bar.tempoAutomations.some(t=>t.ratioPosition!==0 || t.isLinear))
      throw Error('Use gp_render + gp_listen for non-linear playback or tempo ramps')
    for(const change of bar.tempoAutomations) tempo=change.value
    const length=bar.calculateDuration()*60000/(960*tempo)
    if(!Number.isFinite(length)||length<=0) throw Error('Invalid bar duration')
    boundaries.push(boundaries.at(-1)+length)
  }
  return boundaries
}

// A playback visit is distinct from a written bar. Coordinates are half-open
// except for the song endpoint, represented by position 1 on the last visit.
const rounded=n=>Number(n.toFixed(6))
export function visit(rows,{bar,occurrence,playbackBar}={}){
  if(playbackBar!==undefined){
    const r=rows[playbackBar-1]
    if(!r||bar!==undefined&&r.bar!==bar||occurrence!==undefined&&r.occurrence!==occurrence)
      throw Error('Playback bar outside score or conflicts with bar/occurrence')
    return r
  }
  const matches=rows.filter(r=>r.bar===(bar??1)&&(occurrence===undefined||r.occurrence===occurrence))
  if(matches.length>1) throw Error('Repeated bar '+(bar??1)+' requires occurrence or playbackBar')
  if(!matches.length) throw Error('Bar outside score or invalid occurrence')
  return matches[0]
}

export function coordinate(rows,row,position=0){
  if(!row||!(position>=0&&position<=1)) throw Error('Position outside playback timeline')
  if(position===1&&row.playbackBar<rows.length) return coordinate(rows,rows[row.playbackBar])
  const {bar,occurrence,playbackBar,beat,span,scoreMs,durationMs}=row
  return {bar,occurrence,playbackBar,position,beat:beat+span*position,scoreMs:scoreMs+durationMs*position}
}

// First element strictly beyond x. Standard binary search avoids rescanning
// thousands of unfolded bars or sync markers for every comparison frame.
export function upperBound(values,key,x){
  let lo=0,hi=values.length
  while(lo<hi){
    const mid=(lo+hi)>>>1
    if(values[mid][key]<=x) lo=mid+1
    else hi=mid
  }
  return lo
}

export function locate(rows,key,x){
  const size=key==='beat'?'span':'durationMs'
  if(!Number.isFinite(x)||x<0||x>rows.at(-1)[key]+rows.at(-1)[size]+1e-6)
    throw Error('Position outside playback timeline')
  const row=rows[upperBound(rows,key,x+1e-7)-1]
  return coordinate(rows,row,Math.max(0,Math.min(1,(x-row[key])/row[size])))
}

export function interpolate(points,key,x){
  const target=key==='beat'?'timeMs':'beat'
  const i=upperBound(points,key,x+1e-7)
  const left=points[i-1],right=points[i]
  if(left&&Math.abs(left[key]-x)<=1e-7) return {value:left[target],source:left.source}
  if(!left||!right) return null
  const ratio=(x-left[key])/(right[key]-left[key])
  return {value:left[target]+ratio*(right[target]-left[target]),source:'interpolated'}
}

export function mappedPoint(ctx,location){
  const m=interpolate(ctx.points,'beat',location.beat)
  return {...location,position:rounded(location.position),beat:rounded(location.beat),
    scoreMs:rounded(location.scoreMs),timeMs:m?rounded(m.value):null,source:m?.source??'uncovered',
    beforeAudio:m&&m.value<0?rounded(-m.value):0}
}

export function playbackRange(ctx,{startBar,bar,occurrence,playbackBar,count=1}){
  const {rows}=ctx
  const row=visit(rows,{bar:bar??(playbackBar===undefined?startBar:undefined),occurrence,playbackBar})
  const from=row.playbackBar-1,to=from+count
  if(to>rows.length) throw Error('Bar outside score')
  const start=mappedPoint(ctx,coordinate(rows,row))
  const end=mappedPoint(ctx,coordinate(rows,rows[to-1],1))
  return {from,to,start,end,durationMs:Math.round(end.scoreMs-start.scoreMs)}
}

// alphaTab truncates the playback ticks of each septuplet separately.
// Sum the written ratios, then round only for presentation.
export function writtenTicks(beat){
  if(beat.graceType) return 0
  const base=beat.duration>0?3840/beat.duration:3840*(-beat.duration)
  const dot=2-1/(2**(beat.dots||0))
  return base*dot*(beat.hasTuplet?beat.tupletDenominator/beat.tupletNumerator:1)
}
export const fretMm=(fret,scale=648)=>scale*(1-2**(-fret/12))
export const positionShift=(a,b,capo=0,scale=648)=>a&&b?Math.abs(fretMm(a+capo,scale)-fretMm(b+capo,scale)):0
