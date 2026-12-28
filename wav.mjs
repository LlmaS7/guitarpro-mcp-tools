import fs from 'node:fs'
import {createHash} from 'node:crypto'
import {bandlimited} from './resample.mjs'

function parseHeader(read,size){
  if(size<12) throw Error('Truncated WAV header')
  const header=read(0,12)
  if(header.toString('ascii',0,4)!=='RIFF'||header.toString('ascii',8,12)!=='WAVE') throw Error('Expected RIFF WAVE')
  const declared=header.readUInt32LE(4)+8
  if(declared>size) throw Error('Truncated WAV data')
  if(declared!==size) throw Error('Invalid WAV file length')
  let fmt,offset,length,chunks=0
  for(let p=12;p+8<=size;){
    if(++chunks>10000) throw Error('Too many WAV chunks')
    const chunk=read(p,8)
    const n=chunk.readUInt32LE(4),name=chunk.toString('ascii',0,4)
    if(p+8+n>size) throw Error('Truncated WAV chunk')
    if(name==='fmt '&&n>=16){
      if(fmt) throw Error('Duplicate format chunk')
      fmt=read(p+8,16)
    }
    if(name==='data'){
      if(offset) throw Error('Multiple audio data chunks')
      offset=p+8
      length=n
    }
    p+=8+n+(n%2)
  }
  if(!fmt||!offset||!length) throw Error('Missing format or audio data')
  const type=fmt.readUInt16LE(0),channels=fmt.readUInt16LE(2)
  const hz=fmt.readUInt32LE(4),bits=fmt.readUInt16LE(14)
  const stride=channels*bits/8
  if(channels<1||channels>8||hz<8000||hz>192000||stride!==fmt.readUInt16LE(12)||
     !(type===1&&[16,24,32].includes(bits)||type===3&&bits===32)||length%stride)
    throw Error('Expected PCM 16/24/32-bit or IEEE float32, 1-8 channels')
  return {type,channels,hz,bits,stride,offset,frames:length/stride}
}

// GP8 may leave interleaved float32 samples in its own temporary directory.
// Require the entire stream to match this export, including clipped samples.
// Unsupported formats or a short read leave the scratch data for inspection.
export function matchesGpRaw(wav,fd){
  const {type,bits,offset,frames,channels}=parseHeader((p,n)=>wav.subarray(p,p+n),wav.length)
  const samples=frames*channels
  if(type!==1||bits!==16||fs.fstatSync(fd).size!==samples*4) return false
  const raw=Buffer.allocUnsafe(64*1024)
  for(let i=0;i<samples;){
    const size=Math.min(raw.length,(samples-i)*4)
    if(fs.readSync(fd,raw,0,size,i*4)!==size) return false
    for(let j=0;j<size;j+=4,i++){
      const x=raw.readFloatLE(j)
      if(!Number.isFinite(x)) return false
      const expected=Math.max(-32768,Math.min(32767,x*32767))
      if(Math.abs(expected-wav.readInt16LE(offset+i*2))>2) return false
    }
  }
  return true
}

export function pcmHeader(size,hz,channels,limit=2205000){
  if(size>limit) throw Error('Clip too large. Use a shorter durationMs')
  const out=Buffer.alloc(44+size)
  out.write('RIFF');out.writeUInt32LE(size+36,4);out.write('WAVEfmt ',8)
  out.writeUInt32LE(16,16);out.writeUInt16LE(1,20);out.writeUInt16LE(channels,22)
  out.writeUInt32LE(hz,24);out.writeUInt32LE(hz*channels*2,28)
  out.writeUInt16LE(channels*2,32);out.writeUInt16LE(16,34)
  out.write('data',36);out.writeUInt32LE(size,40)
  return out
}

// A small read-only window works identically on a buffer and a seekable file.
// Coarse energy analysis is independent of the optional pitch observations.
function analyze(read,size,{startMs=0,durationMs=30000,minGapMs=60,riseDb=7}={},includeAudio=false,signal=false,pcmLimit){
  const {type,channels,hz,bits,stride,offset,frames}=parseHeader(read,size)
  if(!Number.isSafeInteger(startMs)||startMs<0||!Number.isFinite(durationMs)||durationMs<=0) throw Error('Invalid window')
  const first=Math.floor(startMs*hz/1000)
  if(first>=frames) throw Error('Start beyond end of audio')
  const end=Math.min(frames,first+Math.ceil(durationMs*hz/1000))
  const hop=Math.round(.01*hz),levels=[]
  const out=includeAudio?pcmHeader((end-first)*channels*2,hz,channels,pcmLimit):null
  // The compact review needs a filtered pitch signal. Collect source samples
  // before downsampling. Keep existing comparison and ranking inputs stable.
  const review=signal==='review'
  const reduce=review?1:Math.max(1,Math.round(hz/12000))
  if(signal&&end-first>hz*31) throw Error('Maximum pitch window is 30 seconds')
  const mono=signal?new Float32Array(Math.ceil((end-first)/reduce)):null
  let peak=0,clipped=0,power=0,j=44,gate=-65
  for(let i=first;i<end;i+=hop){
    const stop=Math.min(i+hop,end)
    const data=read(offset+i*stride,(stop-i)*stride)
    let sum=0
    for(let k=0;k<data.length;k+=bits/8){
      const x=type===3?data.readFloatLE(k):data.readIntLE(k,bits/8)/2**(bits-1)
      if(!Number.isFinite(x)) throw Error('Invalid sample')
      peak=Math.max(peak,Math.abs(x))
      if(Math.abs(x)>=.9999) clipped++
      sum+=x*x
      if(out){out.writeInt16LE(Math.max(-32768,Math.min(32767,Math.round(x*32768))),j);j+=2}
      if(mono) mono[Math.floor((i-first+k/stride)/reduce)]+=x/(channels*reduce)
    }
    power+=sum
    const level=10*Math.log10(1e-12+sum/((stop-i)*channels))
    levels.push(level)
    gate=Math.max(gate,level-40)
  }
  const events=[]
  for(let i=1;i<levels.length;i++){
    const db=levels[i]-levels.slice(Math.max(0,i-4),i).reduce((a,b)=>a+b)/Math.min(i,4)
    const ms=Math.round((first+i*hop)*1000/hz)
    if(levels[i]>gate&&db>=riseDb&&ms-(events.at(-1)?.ms??-Infinity)>=minGapMs)
      events.push({ms,riseDb:Math.round(db)})
  }
  const rate=review?Math.min(12000,hz):hz/reduce
  const pitch=review?bandlimited(mono,hz,rate):mono
  return {...(out?{audio:out.toString('base64')}:{}),...(pitch?{mono:pitch,rate}:{}),
    sampleRate:hz,channels,bits,totalMs:Math.round(frames*1000/hz),startMs,endMs:Math.round(end*1000/hz),
    rmsDbFS:power?Number((10*Math.log10(power/((end-first)*channels))).toFixed(2)):null,
    peakDbFS:peak?Number((20*Math.log10(peak)).toFixed(2)):null,nearClipSamples:clipped,
    candidateCount:events.length,candidates:events.slice(0,160),resolutionMs:10,
    note:'Energy rises only. Window start is not counted. Verify against audio. These are not inferred beats.'}
}

export function analyzeWav(data,options,includeAudio,signal){
  return analyze((pos,n)=>data.subarray(pos,pos+n),data.length,options,includeAudio,signal)
}

export function analyzeFile(file,options,includeAudio=false,{digest=true,signal=false,pcmLimit}={}){
  const fd=fs.openSync(file,'r')
  try{
    const st=fs.fstatSync(fd)
    if(!st.isFile()||st.nlink!==1||st.size>2**32+7) throw Error('Expected a regular RIFF WAV up to 4 GiB')
    function read(pos,n,buffer=Buffer.allocUnsafe(n)){
      let done=0
      while(done<n){
        const count=fs.readSync(fd,buffer,done,n-done,pos+done)
        if(!count) throw Error('Truncated WAV')
        done+=count
      }
      return buffer
    }
    const info=analyze(read,st.size,options,includeAudio,signal,pcmLimit)
    if(digest){
      const hash=createHash('sha256'),buffer=Buffer.allocUnsafe(256*1024)
      for(let i=0;i<st.size;i+=buffer.length){
        const n=Math.min(buffer.length,st.size-i)
        hash.update(read(i,n,buffer).subarray(0,n))
      }
      info.sha256=hash.digest('hex')
    }
    const now=fs.fstatSync(fd)
    if(st.size!==now.size||st.ctimeMs!==now.ctimeMs||st.mtimeMs!==now.mtimeMs) throw Error('Audio changed during read')
    return info
  }finally{fs.closeSync(fd)}
}
