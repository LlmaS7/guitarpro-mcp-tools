import {z} from 'zod'

export const expectedSha256=z.string().regex(/^[a-f0-9]{64}$/).optional()
const index=z.int().min(1).max(65535)
const string=z.int().min(1).max(12)
const fret=z.int().min(0).max(36)
const dynamic=z.enum(['PPP','PP','P','MP','MF','F','FF','FFF'])
const finger=z.enum(['P','I','M','A','C','None'])
const text=z.string().max(240).regex(/^[^\x00-\x1f]+$/u).nullable()
const position={track:index,bar:index,staff:index.default(1),voice:index.max(4).default(1),
  beat:index.optional(),offsetTicks:z.int().min(0).max(1000000).optional()}
const note=z.strictObject({string,fret,dead:z.boolean().optional(),palmMute:z.boolean().optional(),
  ghost:z.boolean().optional(),letRing:z.boolean().optional()})
const notes=z.array(note).max(12)
const rhythm={ticks:z.int().min(1).max(15360).optional(),
  duration:z.enum(['Long','DoubleWhole','Whole','Half','Quarter','Eighth','16th','32nd','64th','128th','256th']).optional(),
  dots:z.int().min(0).max(3).optional(),tuplet:z.array(index.max(32)).length(2).optional()}
const beat=z.strictObject({...rhythm,notes,dynamic:dynamic.optional(),text:text.optional()})
const actions={
  replaceNote:{string,newString:string.optional(),fret:fret.optional(),midi:z.int().min(0).max(127).optional()},
  replaceBeat:{notes},
  replaceRange:{count:index.max(128),beats:z.array(beat).min(1).max(128)},
  setDuration:rhythm,setDynamic:{dynamic},setText:{text},
  setBrush:{type:z.enum(['None','BrushDown','BrushUp','ArpeggioDown','ArpeggioUp']),ticks:z.int().positive().max(3840).optional()},
  setBend:{string,points:z.array(z.array(z.int().min(0).max(60)).length(2).refine(pair=>pair[1]<=24)).max(4)
    .describe('2–4 [position 0..60, quarter tones], or [] to remove. A pair of middle points must be level.')},
  setFingering:{string,left:finger.optional(),right:finger.optional()},
  setHarmonic:{string,type:z.enum(['None','Natural','Artificial','Pinch','Tap','Semi','Feedback']),
    harmonicFret:z.number().min(2.4).max(24).optional().describe('Node relative to fretted note, or to open string for Natural')},
  setTechnique:{string:string.optional(),palmMute:z.boolean().optional(),dead:z.boolean().optional(),letRing:z.boolean().optional(),
    ghost:z.boolean().optional(),hammer:z.boolean().optional(),leftHandTapped:z.boolean().optional(),tap:z.boolean().optional(),
    vibrato:z.enum(['None','Slight','Wide']).optional(),beatVibrato:z.enum(['None','Slight','Wide']).optional(),
    slide:z.int().min(0).max(255).optional().describe('GPIF slide flags'),accent:z.int().min(0).max(31).optional(),
    tremolo:z.enum(['None','8','16','32']).optional(),wah:z.enum(['None','Open','Closed']).optional(),
    pickStroke:z.enum(['None','Up','Down']).optional()},
  setAutomation:{type:z.enum(['Tempo','Volume','Pan','Sound']),position:z.number().min(0).lt(1).default(0),
    value:z.union([z.number(),z.string().min(1).max(256).regex(/^[^\x00-\x1f]+$/u)]),linear:z.boolean().optional()}
}
export const edits=z.array(z.discriminatedUnion('op',Object.entries(actions).map(([op,shape])=>
  z.strictObject({...position,op:z.literal(op),...shape})))).min(1).max(128)
  .describe('Ordered edits within one bar. 1-based track, staff, voice, beat and high-to-low string. Use beat OR offsetTicks at 960/quarter. Preserve total voice length. Tempo is global.')
