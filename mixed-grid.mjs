// Mixed straight/tuplet grids use 1680 points per quarter. This is
// divisible by 1, 2, 3, 4, 5, 6, 7, 8 and 16, including exact sevenths.
export const divisions=[1,2,3,4,5,6,7,8,16]
export const quarter=1680
const fail=message=>{throw Error(message)}

export function mixedClock(clock,track,trackIndex){
  const {perBar,raw}=clock
  const quarters=perBar/quarter
  if(!Number.isInteger(quarters)) fail('Auto grid requires a whole number of quarter beats per bar. Use a fixed grid for this meter.')
  const locked=new Map(),groups=new Map(),chosen=new Map(),plan=[]
  for(const hint of track.subdivisions??[]){
    const key=(hint.bar-1)*quarters+hint.beat-1
    if(locked.has(key)||hint.beat>quarters) fail('Duplicate or out-of-range subdivision hint')
    locked.set(key,hint.division)
  }
  for(const [i,e] of track.events.entries()){
    if(e.endMs<=e.startMs||i&&e.startMs<track.events[i-1].endMs-1e-6)
      fail('Use sorted non-overlapping events in auto mode. Group simultaneous pitches.')
    const pair=[e.startMs,e.endMs].map(raw)
    for(const [kind,point] of pair.entries()){
      point.begin=kind===0
      const slot=Math.floor(point.unit/quarter)
      if(!groups.has(slot)) groups.set(slot,[])
      groups.get(slot).push(point)
    }
  }
  // Keep alternative boundary decisions so an attack just before a
  // quarter and its release just after it cannot collapse onto one tick.
  let prior=[]
  for(const [slot,points] of [...groups].sort(([a],[b])=>a-b)){
    const next=[]
    for(const n of locked.has(slot)?[locked.get(slot)]:divisions){
      const stride=quarter/n
      const units=points.map(p=>Math.round(p.unit/stride)*stride)
      if(points.some((p,i)=>i&&(!p.begin?units[i]<=units[i-1]:units[i]<units[i-1]))) continue
      const errors=points.map((p,i)=>Math.abs(units[i]-p.unit)*p.step)
      const complexity=({1:0,2:1,3:3.5,4:2,5:6,6:5,7:8,8:4,16:9})[n]
      // Prefer repeated groups and legible rhythms when candidates are
      // within a few milliseconds. Never delete merged observations.
      const cost=Math.sqrt(errors.reduce((s,e)=>s+e*e,0)/errors.length)+complexity
      let best
      for(const prev of prior.length?prior:[null]){
        if(prev&&(points[0].begin?units[0]<prev.end:units[0]<=prev.end)) continue
        const score=cost+(prev?.score??0)+(prev&&prev.n!==n?1:0)
        if(!best||score<best.score) best={prev,n,score,slot,end:units.at(-1)}
      }
      if(best) next.push(best)
    }
    if(!next.length) fail('Event too short for the available subdivisions near quarter '+(slot+1)+'. Check timestamps or overrides.')
    prior=next
  }
  for(let state=prior.sort((a,b)=>a.score-b.score)[0];state;state=state.prev)
    chosen.set(state.slot,state.n)
  for(const [slot,div] of locked) chosen.set(slot,div)
  for(const [slot,division] of chosen){
    if(division>1||locked.has(slot)) plan.push({track:trackIndex+1,bar:1+Math.floor(slot/quarters),beat:1+slot%quarters,division})
  }
  function snap(ms){
    const p=raw(ms)
    const stride=quarter/(chosen.get(Math.floor(p.unit/quarter))||1)
    const unit=Math.round(p.unit/stride)*stride
    return {unit,error:Math.abs(p.unit-unit)*p.step,step:stride*p.step}
  }
  function cell(start,until){
    const slot=Math.floor(start/quarter)
    const division=chosen.get(slot)||1
    const step=quarter/division
    const remain=Math.min(until-start,quarter-start%quarter)
    const tuplet=[3,5,6,7].includes(division)
    let units=step
    if(!tuplet){
      while(units*2<=remain&&start%(units*2)===0) units*=2
      if(units===quarter&&start%quarter===0){
        while(units<4*quarter&&units*2<=until-start&&start%perBar+units*2<=perBar&&
              start%perBar%(units*2)===0) units*=2
      }
    }
    if(units>until-start) fail('A mixed rhythm crosses a grid boundary. Specify subdivisions for that beat.')
    return {units,denominator:tuplet?(division===3?8:16):4*quarter/units,tuplet:tuplet?division:0}
  }
  plan.sort((a,b)=>a.bar-b.bar||a.beat-b.beat)
  return {snap,cell,plan}
}
