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
