import {Settings,midi,synth} from '@coderline/alphatab'
import {readFileSync} from 'node:fs'

const rate=44100
const font=new URL('./node_modules/@coderline/alphatab/dist/soundfont/sonivox.sf2',import.meta.url)

function header(size){
  const h=Buffer.alloc(44)
  h.write('RIFF')
  h.writeUInt32LE(size+36,4)
  h.write('WAVEfmt ',8)
  h.writeUInt32LE(16,16)
  h.writeUInt16LE(1,20)
  h.writeUInt16LE(2,22)
  h.writeUInt32LE(rate,24)
  h.writeUInt32LE(rate*4,28)
  h.writeUInt16LE(4,32)
  h.writeUInt16LE(16,34)
  h.write('data',36)
  h.writeUInt32LE(size,40)
  return h
}

// Keep global tempo, rests and end-of-track timing when auditioning one part.
class PreviewHandler extends midi.AlphaSynthMidiFileHandler {
  constructor(file,score,track){
    super(file)
    const solo=score.tracks.some(t=>t.playbackInfo.isSolo)
    this.enabled=score.tracks.map(({playbackInfo:p},i)=>track!==undefined
      ? i+1===track : !p.isMute && (!solo || p.isSolo))
  }
  addNote(index,...args){
    if(this.enabled[index]) super.addNote(index,...args)
  }
}

export function preview(score,track){
  if(track>score.tracks.length) throw Error('Track outside score')
  const file=new midi.MidiFile()
  const handler=new PreviewHandler(file,score,track)
  new midi.MidiFileGenerator(score,new Settings(),handler).generate()
  const options=new synth.AudioExportOptions()
  options.sampleRate=rate
  options.soundFonts=[readFileSync(font)]
  // With explicit soundFonts alphaTab 1.8.4 needs no live player or output device.
  const renderer=synth.AlphaSynth.prototype.exportAudio(options,file,[],new Map())
  const blocks=[]
  let size=0,peak=0,clippedSamples=0
  for(let chunk; (chunk=renderer.render(500));){
    const samples=chunk.samples
    size+=samples.length*2
    if(!samples.length || size>rate*4*600) throw Error('Invalid audio or preview exceeds 600 seconds')
    const pcm=Buffer.allocUnsafe(samples.length*2)
    for(let i=0;i<samples.length;i++){
      const value=Math.round(samples[i]*32768)
      if(!Number.isFinite(value)) throw Error('Invalid audio sample')
      const sample=Math.max(-32768,Math.min(32767,value))
      if(sample!==value) clippedSamples++
      peak=Math.max(peak,Math.abs(sample))
      pcm.writeInt16LE(sample,i*2)
    }
    blocks.push(pcm)
  }
  if(!size) throw Error('Empty preview')
  return {bytes:Buffer.concat([header(size),...blocks]),mode:'preview',track,source:'alphaTab / Sonivox SF2',
    nativeRse:false,sampleRate:rate,channels:2,durationMs:Math.round(size*1000/(rate*4)),
    peak:peak/32768,silent:peak===0,clippedSamples}
}
