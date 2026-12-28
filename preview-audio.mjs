import {pcmHeader} from './wav.mjs'
import {bandlimited} from './resample.mjs'

// Accept only the canonical 44-byte PCM16 clips produced by wav.mjs. This
// operation belongs after analysis and caching, on the inline copy alone.
export function makePreview(bytes,profile='original'){
  if(profile==='original') return {bytes,profile}
  if(profile!=='draft'&&profile!=='standard') throw Error('Unknown preview profile')
  if(!Buffer.isBuffer(bytes)||bytes.length<=44) throw Error('Expected a PCM16 WAV clip')
  const channels=bytes.readUInt16LE(22),rate=bytes.readUInt32LE(24)
  const frames=(bytes.length-44)/(channels*2)
  if(channels<1||channels>8||rate<8000||rate>192000||!Number.isInteger(frames))
    throw Error('Invalid preview format or frame count')
  const header=pcmHeader(0,rate,channels)
  header.writeUInt32LE(bytes.length-8,4)
  header.writeUInt32LE(bytes.length-44,40)
  if(!header.equals(bytes.subarray(0,44))) throw Error('Expected a canonical PCM16 WAV clip')
  const fallback=reason=>({bytes,profile:'original',reason})
  if(channels>2) return fallback('multichannel')
  const target=Math.min(rate,profile==='draft'?16000:24000)
  if(target===rate&&channels===1) return {bytes,profile}

  const samples=new Float32Array(frames)
  // Check short windows so a louder passage cannot mask a missing part.
  // Ignore only energy below two PCM units RMS at the quantization floor.
  const windows=Math.max(1,Math.round(frames*50/rate))
  const energy=new Float64Array(windows)
  let pos=44
  for(let w=0;w<windows;w++){
    const start=Math.floor(w*frames/windows),end=Math.floor((w+1)*frames/windows)
    let left=0,right=0,mid=0
    for(let i=start;i<end;i++){
      const l=bytes.readInt16LE(pos),r=channels===2?bytes.readInt16LE(pos+2):l
      pos+=channels*2
      const v=(l+r)/2
      samples[i]=v
      left+=l*l
      right+=r*r
      mid+=v*v
    }
    if(left+right>8*(end-start)){
      if(Math.max(left,right)>64*Math.min(left,right)) return fallback('channel-imbalance')
      if(mid<.175*(left+right)) return fallback('phase-cancellation')
    }
    energy[w]=mid/(end-start)
  }
  const filtered=bandlimited(samples,rate,target)
  const count=filtered.length
  const out=pcmHeader(count*2,target,1,bytes.length-44)
  for(let w=0;w<windows;w++){
    const start=Math.floor(w*count/windows),end=Math.floor((w+1)*count/windows)
    let power=0
    for(let i=start;i<end;i++){
      const v=Math.round(filtered[i])
      if(v>32767||v< -32768) return fallback('clipping-risk')
      out.writeInt16LE(v,44+i*2)
      power+=v*v
    }
    // A window dominated by out-of-band content would all but disappear.
    if(energy[w]>4&&power<.1*energy[w]*(end-start)) return fallback('bandwidth-loss')
  }
  return {bytes:out,profile}
}
