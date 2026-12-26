import {model} from '@coderline/alphatab'
import {isDeepStrictEqual} from 'node:util'

function endpoint(n){
  if(n) return {bar:n.beat.voice.bar.index+1,beat:n.beat.index+1,fret:n.fret}
}
export function beatInfo(beat,staff){
  const strings=list=>list.filter(n=>n.string>0).map(n=>staff.tuning.length+1-n.string)
  const tremoloTicks=beat.tremoloPicking?.getDurationAsTicks(beat.duration)
  return {beat:beat.index+1,duration:model.Duration[beat.duration],dots:beat.dots||undefined,
    dynamicName:model.DynamicValue[beat.dynamics],text:beat.text||undefined,
    tuplet:beat.hasTuplet?[beat.tupletNumerator,beat.tupletDenominator]:undefined,
    grace:beat.graceType?model.GraceType[beat.graceType]:undefined,
    tap:beat.tap||undefined,slap:beat.slap||undefined,pop:beat.pop||undefined,
    beatVibrato:beat.vibrato?model.VibratoType[beat.vibrato]:undefined,
    wah:beat.wahPedal?model.WahPedal[beat.wahPedal]:undefined,
    pickStroke:beat.pickStroke?model.PickStroke[beat.pickStroke]:undefined,
    tremolo:beat.isTremolo?{marks:beat.tremoloPicking.marks,intervalTicks:tremoloTicks}:undefined,
    brushStrings:beat.brushType?{strings:strings(beat.notes),muted:strings(beat.notes.filter(n=>n.isDead))}:undefined}
}

export function noteInfo(n){
  const other=n.hammerPullDestination
  const fretted=n.realValueWithoutHarmonic
  const harmonic=n.harmonicType?{
    type:model.HarmonicType[n.harmonicType],node:n.harmonicValue,frettedMidi:fretted,
    writtenMidi:n.displayValueWithoutBend,interval:n.harmonicPitch||null,
    soundingMidi:n.harmonicPitch?n.realValue:null,
    estimatedHz:n.harmonicPitch?Number((440*2**((n.realValue-69)/12)).toFixed(2)):null,
    source:'alphaTab harmonic model, not a measured frequency'
  }:undefined
  const peak=n.bendPoints?.reduce((a,b)=>a.value>=b.value?a:b)
  return {harmonicInfo:harmonic,
    ghost:n.isGhost||undefined,leftHandTapped:n.isLeftHandTapped||undefined,
    left:n.leftHandFinger>=0?model.Fingers[n.leftHandFinger]:undefined,
    right:n.rightHandFinger>=0?model.Fingers[n.rightHandFinger]:undefined,
    slideIn:n.slideInType?model.SlideInType[n.slideInType]:undefined,
    slideOut:n.slideOutType?model.SlideOutType[n.slideOutType]:undefined,
    slideTo:endpoint(n.slideTarget),tieFrom:endpoint(n.tieOrigin),tieTo:endpoint(n.tieDestination),
    legatoFrom:endpoint(n.hammerPullOrigin),legatoTo:endpoint(other),
    legato:other?(other.fret>n.fret?'hammer-on':other.fret<n.fret?'pull-off':'unison'):undefined,
    vibratoName:n.vibrato?model.VibratoType[n.vibrato]:undefined,
    bendInfo:peak?{offsetScale:60,unit:'quarter tone',peak:peak.value,firstPeak:peak.offset,
      release:n.bendPoints.at(-1).value<peak.value}:undefined}
}

// Emit bounded paths instead of a second full serialization of each score.
export function differences(left,right,limit=80){
  const changes=[]
  function visit(a,b,path){
    if(changes.length>=limit||isDeepStrictEqual(a,b)) return
    if(a&&b&&typeof a==='object'&&typeof b==='object'){
      for(const k of new Set([...Object.keys(a),...Object.keys(b)])){
        if(changes.length>=limit) break
        visit(a[k],b[k],path+(Array.isArray(a)?'['+(Number(k)+1)+']':'.'+k))
      }
    }else{
      const small=x=>x==null?null:JSON.stringify(x).length>400?'(see gp_inspect)':x
      changes.push({path,before:small(a),after:small(b)})
    }
  }
  for(let i=0;i<Math.max(left.length,right.length)&&changes.length<limit;i++)
    visit(left[i],right[i],'bar['+(i+1)+']')
  return {changes,possiblyTruncated:changes.length>=limit}
}
