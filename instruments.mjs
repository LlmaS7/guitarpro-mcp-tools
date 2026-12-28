import {z} from 'zod'
import {existsSync} from 'node:fs'

// Zero-based General MIDI program identifiers. A drum kit has a dedicated
// channel and articulation map, not a melodic program number.
const names=[
  'Grand Piano|Bright Piano|Electric Grand|Honky-tonk Piano|Electric Piano 1|Electric Piano 2|Harpsichord|Clavinet',
  'Celesta|Glockenspiel|Music Box|Vibraphone|Marimba|Xylophone|Tubular Bells|Dulcimer',
  'Drawbar Organ|Percussive Organ|Rock Organ|Church Organ|Reed Organ|Accordion|Harmonica|Tango Accordion',
  'Nylon Guitar|Steel Guitar|Jazz Guitar|Clean Electric Guitar|Muted Electric Guitar|Overdriven Guitar|Distortion Guitar|Guitar Harmonics',
  'Acoustic Bass|Finger Bass|Pick Bass|Fretless Bass|Slap Bass 1|Slap Bass 2|Synth Bass 1|Synth Bass 2',
  'Violin|Viola|Cello|Contrabass|Tremolo Strings|Pizzicato Strings|Harp|Timpani',
  'String Ensemble 1|String Ensemble 2|Synth Strings 1|Synth Strings 2|Choir Aahs|Voice Oohs|Synth Voice|Orchestra Hit',
  'Trumpet|Trombone|Tuba|Muted Trumpet|French Horn|Brass Section|Synth Brass 1|Synth Brass 2',
  'Soprano Sax|Alto Sax|Tenor Sax|Baritone Sax|Oboe|English Horn|Bassoon|Clarinet',
  'Piccolo|Flute|Recorder|Pan Flute|Blown Bottle|Shakuhachi|Whistle|Ocarina',
  'Square Lead|Saw Lead|Calliope Lead|Chiff Lead|Charang Lead|Voice Lead|Fifths Lead|Bass and Lead',
  'New Age Pad|Warm Pad|Polysynth Pad|Choir Pad|Bowed Pad|Metallic Pad|Halo Pad|Sweep Pad',
  'Rain FX|Soundtrack FX|Crystal FX|Atmosphere FX|Brightness FX|Goblins FX|Echoes FX|Sci-Fi FX',
  'Sitar|Banjo|Shamisen|Koto|Kalimba|Bagpipe|Fiddle|Shanai',
  'Tinkle Bell|Agogo|Steel Drums|Woodblock|Taiko Drum|Melodic Tom|Synth Drum|Reverse Cymbal',
  'Guitar Fret Noise|Breath Noise|Seashore|Bird Tweet|Telephone Ring|Helicopter|Applause|Gunshot'
].flatMap(s=>s.split('|'))
const aliases=new Map([['piano',0],['guitar',25],['clean',27],['electric',29],['bass',33],['violin',40]])
const presets=names.map((name,program)=>{
  const bass=program>=32&&program<=39,guitar=program>=24&&program<=31
  const tuning=guitar?['E4','B3','G3','D3','A2','E2']:bass?['G2','D2','A1','E1']:[]
  const alias=[...aliases].find(([,p])=>program===p)?.[0]
  return {id:'gm-'+String(program).padStart(3,'0'),alias,name,program,tuning,
    kind:tuning.length?'strings':'pitched',clef:bass||[42,43,58].includes(program)?'F4':'G2'}
})
presets.push({id:'drums',name:'Standard Drum Kit',kind:'percussion',clef:'Neutral'})
// These five parts produced non-silent isolated windows in a GP8 8.1.5.31
// export. This does not certify the soundbank or levels on the caller's PC.
const verified=new Set(['gm-027','gm-029','gm-033','gm-040','drums'])
export const instrumentId=z.string().trim().min(1).max(32)
export const instrumentSettings={
  id:instrumentId.optional(),query:z.string().trim().min(1).max(80).optional(),
  offset:z.int().min(0).max(129).default(0),limit:z.int().min(1).max(40).default(20)
}
export function instrumentById(id){
  const item=presets.find(p=>p.id===id||p.alias===id)
  if(!item) throw Error('Unknown instrument '+id+'. Use gp_instruments for valid IDs.')
  return item
}
export function instruments({id,query,offset=0,limit=20}){
  const font=existsSync(new URL('./node_modules/@coderline/alphatab/dist/soundfont/sonivox.sf2',import.meta.url))
  const list=(id?[instrumentById(id)]:presets).filter(p=>!query||
    [p.id,p.alias,p.name,p.kind].some(v=>v?.toLowerCase().includes(query.toLowerCase())))
  const items=list.slice(offset,offset+limit).map(p=>({...p,writable:true,
    offlinePreview:font,gp8Verified:verified.has(p.id),engine:'MIDI'}))
  return {total:list.length,offset,items,nextOffset:offset+items.length<list.length?offset+items.length:undefined,
    note:'Use id for gp_structure. gp_build takes zero-based program and high-to-low tuning or type percussion. Offline preview uses the bundled SF2. gp8Verified identifies non-silent GP8 8.1.5.31 test windows only. Tone, clipping and local RSE availability are unverified.'}
}
