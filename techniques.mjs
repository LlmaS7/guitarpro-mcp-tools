import {model} from '@coderline/alphatab'
import {isDeepStrictEqual} from 'node:util'
import {writtenTicks} from './timing.mjs'

const slideInNames=[null,'fromBelow','fromAbove']
const slideOutNames=[null,'shift','legato','up','down','pickDown','pickUp']
const accents=[null,'normal','heavy','tenuto']
const rounded=x=>Math.round(x*1e6)/1e6

function namedMarks(n){
  const marks={}
  if(n.slideInType) marks.slideIn=slideInNames[n.slideInType]
  if(n.slideOutType) marks.slideOut=slideOutNames[n.slideOutType]
  if(n.accentuated) marks.accent=accents[n.accentuated]
  if(n.isStaccato) marks.staccato=true
  if(n.bendPoints?.length>=2){
    const points=n.bendPoints,first=points[0],last=points.at(-1)
    const percent=p=>rounded(p.offset*100/60)
    const bend={from:first.value/2,to:last.value/2,startPercent:percent(first),endPercent:percent(last)}
    if(points.length>2){
      bend.mid=points[1].value/2
      bend.midPercent=percent(points[1])
      if(points.at(-2).offset!==points[1].offset) bend.holdPercent=percent(points.at(-2))
    }
    if(points.length<=4&&(points.length!==4||points[1].value===points[2].value)) marks.bend=bend
  }
  return marks
}

// Some link flags and curve midpoints silently disappear in the decoder.
// Verify the final requested semantics before a patch or variation can escape.
export function verifyNamedEdits(score,edits){
  const changes=new Map()
  for(const [i,e] of edits.entries()){
    if(e.op!=='setTechnique'||!('slideIn' in e||'slideOut' in e||'bend' in e||
      'staccato' in e||('accent' in e&&typeof e.accent!=='number'))) continue
    const st=score.tracks[e.track-1].staves[(e.staff??1)-1]
    const beats=st.bars[e.bar-1].voices[(e.voice??1)-1]?.beats??[]
    let offset=0
    const beat=e.beat?beats[e.beat-1]:beats.find(b=>{
      const hit=Math.round(offset)===e.offsetTicks
      offset+=writtenTicks(b)
      return hit
    })
    const note=beat?.notes.find(n=>st.tuning.length+1-n.string===e.string)
    if(!note) throw Error('Edit '+(i+1)+': cannot verify named technique at final note position')
    const expected=changes.get(note)??{}
    for(const key of ['slideIn','slideOut','accent','staccato','bend'])
      if(key in e&&typeof e[key]!=='number') expected[key]={index:i+1,value:e[key]}
    changes.set(note,expected)
  }
  for(const [note,expected] of changes){
    const actual=namedMarks(note)
    for(const [key,{index,value}] of Object.entries(expected)){
      const fail=why=>{throw Error('Edit '+index+' ('+key+'): '+why)}
      if(key==='bend'&&value){
        const got=actual.bend
        const pct=x=>rounded(Math.round(x*60/100)*100/60)
        if(!got||got.from!==(value.from??0)||got.to!==value.to||got.startPercent!==pct(value.startPercent??0)||
          got.endPercent!==pct(value.endPercent??100)||got.mid!==value.mid||
          (value.mid!==undefined&&got.midPercent!==pct(value.midPercent??((value.startPercent??0)+(value.endPercent??100))/2))||
          got.holdPercent!==(value.holdPercent===undefined?undefined:pct(value.holdPercent)))
          fail('Curve cannot be preserved on GPIF readback. Use a representable bend or release.')
      }else if((actual[key]??null)!==(value||null)) fail('Requested mark did not survive. Check the target note.')
      if(key==='slideOut'&&['legato','shift'].includes(value)){
        const target=note.slideTarget
        if(!target||target.slideOrigin!==note||target.beat!==note.beat.nextBeat||target.string!==note.string||
          target.fret===note.fret||target.isTieDestination||note.isDead||target.isDead)
          fail('A linked slide needs a different fretted note on the same string in the next beat')
      }
    }
  }
}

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
  const marks=namedMarks(n)
  const slideFlags=([0,16,32][n.slideInType]||0)|([0,1,2,8,4,64,128][n.slideOutType]||0)
  return {harmonicInfo:harmonic,marks:Object.keys(marks).length?marks:undefined,
    slideFlags:slideFlags||undefined,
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
