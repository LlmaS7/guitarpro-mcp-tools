import {z} from 'zod'
import path from 'node:path'
import {spawnSync} from 'node:child_process'
import {renderer,hash} from './render.mjs'
import {analyzeFile,analyzeWav,pcmHeader} from './wav.mjs'

export const audibleProfile=z.enum(['draft','standard','original'])
export const deliverySettings={
  audio:z.boolean().optional().describe('False returns measurements only. True without a profile always sends the full PCM16 window.'),
  audioProfile:z.enum(['analysis',...audibleProfile.options]).optional().describe('Inline only. analysis: metrics, draft: 16 kHz mono, standard: 24 kHz mono, original (default): full PCM16. Use original for uncertain notes, tone and stereo.'),
  forceAudio:z.boolean().optional().describe('Resend the entire batch even if every clip has already been returned in this session.')
}
export const listenSettings={
  ...deliverySettings,saveClip:z.boolean().default(false),
  channel:z.enum(['original','left','right','mix']).default('original'),
  speed:z.number().min(.5).max(1.5).default(1),
  sampleRate:z.int().min(8000).max(48000).optional(),
  cache:z.enum(['reuse','refresh','only']).default('reuse')
}

const inlineLimit=2205000
function channels(samples,n,side){
  if(side==='original'||side==='left'&&n===1||side==='mix'&&n===1) return samples
  if(side==='right'&&n===1) throw Error('Mono WAV has no right channel')
  const out=Buffer.alloc(samples.length/n)
  for(let i=0;i<out.length;i+=2){
    let value=0
    if(side==='mix'){
      for(let c=0;c<n;c++) value+=samples.readInt16LE(i*n+c*2)
      value=Math.round(value/n)
    }else value=samples.readInt16LE(i*n+(side==='right'?2:0))
    out.writeInt16LE(value,i)
  }
  return out
}

function processClip(src,{speed,channel,sampleRate}){
  const n=channel==='original'?src.channels:1
  const hz=sampleRate??src.sampleRate
  let data=channels(Buffer.from(src.audio,'base64').subarray(44),src.channels,channel)
  if(speed!==1||hz!==src.sampleRate){
    const exe=process.env.GP8_FFMPEG||'ffmpeg'
    if(process.env.GP8_FFMPEG&&!path.isAbsolute(exe)) throw Error('Set GP8_FFMPEG to an absolute executable path')
    const result=spawnSync(exe,['-hide_banner','-loglevel','error','-nostdin','-threads','1',
      '-protocol_whitelist','pipe','-f','s16le','-ac',String(n),'-ar',String(src.sampleRate),'-i','pipe:0',
      '-af','atempo='+speed,'-ar',String(hz),'-ac',String(n),'-f','s16le','pipe:1'],
      {input:data,windowsHide:true,timeout:12000,maxBuffer:8*1024**2})
    if(result.error?.code==='ENOENT') throw Error('Pitch-preserving speed or resampling needs FFmpeg. Set GP8_FFMPEG or use speed 1 and the original sample rate.')
    if(result.error||result.status!==0) throw Error('Audio processing failed: '+(result.error?.message||result.stderr.toString().slice(-200)))
    data=result.stdout
  }
  if(!data.length||data.length%(2*n)) throw Error('No complete output samples. Choose a longer window.')
  const out=pcmHeader(data.length,hz,n,8*1024**2)
  data.copy(out,44)
  return out
}

export function listenWav(filePath,a,io,expectedSha256){
  const {speed=1,channel='original',audio=true,saveClip=false,cache='reuse',sampleRate}=a
  const signal=a.audioProfile==='analysis'?'review':false
  const measured=analyzeFile(filePath,a,true,{pcmLimit:32*1024**2,signal})
  const src=signal?io.reviewWindow(measured):measured
  if(expectedSha256&&src.sha256!==expectedSha256) throw Error('Reference recording changed during playback')
  const key=hash(JSON.stringify(['wav-clip-v1',src.sha256,a.startMs??0,a.durationMs,channel,speed,
    sampleRate??src.sampleRate,a.cacheContext??null]))
  const store=renderer('listen',io)
  const hit=(saveClip||cache==='only')&&cache!=='refresh'&&store.lookup(key)
  if(!hit&&cache==='only') throw Error('No verified saved clip. No processing started.')
  const bytes=hit?hit.bytes:processClip(src,{speed,channel,sampleRate})
  if(audio&&bytes.length>inlineLimit+44) throw Error('Clip too large. Shorten the source window or set audio:false and saveClip:true.')
  const out=analyzeWav(bytes)
  const published=hit?hit.info:saveClip?store.publish(key,bytes,{durationMs:out.totalMs,batched:false}):null
  const {audio:unused,...base}=src
  return {...base,file:path.basename(filePath),clipBits:16,channel,speed,
    sourceStartMs:src.startMs,sourceEndMs:src.endMs,sourceDurationMs:src.endMs-src.startMs,
    outputMs:out.totalMs,outputSampleRate:out.sampleRate,outputChannels:out.channels,
    outputPeakDbFS:out.peakDbFS,outputSha256:hash(bytes),cacheKey:key,cacheHit:!!hit,
    clipFile:published?.file,clipName:published&&path.basename(published.file),
    audio:audio?bytes.toString('base64'):undefined}
}
