// Windowed energy detector, independent of the model's pitch estimates.
export function analyzeWav(data,{startMs=0,durationMs=30000,minGapMs=60,riseDb=7}={},includeAudio=false){
  const tag=i=>data.toString('ascii',i,i+4)
  if(tag(0)!=='RIFF'||tag(8)!=='WAVE') throw Error('Expected RIFF WAVE')
  let fmt,offset,length
  for(let p=12;p+8<=data.length;){
    const n=data.readUInt32LE(p+4)
    if(p+8+n>data.length) throw Error('Truncated WAV chunk')
    if(tag(p)==='fmt '&&n>=16) fmt=p+8
    if(tag(p)==='data'){offset=p+8;length=n}
    p+=8+n+(n%2)
  }
  if(!fmt||!offset||!length) throw Error('Missing format or audio data')
  const type=data.readUInt16LE(fmt),channels=data.readUInt16LE(fmt+2)
  const hz=data.readUInt32LE(fmt+4),bits=data.readUInt16LE(fmt+14)
  const stride=channels*bits/8
  if(channels<1||channels>8||hz<8000||hz>192000||stride!==data.readUInt16LE(fmt+12)||
     !(type===1&&[16,24,32].includes(bits)||type===3&&bits===32)||length%stride)
    throw Error('Expected PCM 16/24/32-bit or IEEE float32, 1-8 channels')
  const frames=length/stride,first=Math.floor(startMs*hz/1000)
  if(first>=frames) throw Error('Start beyond end of audio')
  const end=Math.min(frames,first+Math.ceil(durationMs*hz/1000))
  const hop=Math.round(.01*hz),levels=[]
  let peak=0,clipped=0,power=0
  for(let i=first;i<end;i+=hop){
    const stop=Math.min(i+hop,end)
    let sum=0
    for(let j=offset+i*stride;j<offset+stop*stride;j+=bits/8){
      const x=type===3?data.readFloatLE(j):data.readIntLE(j,bits/8)/2**(bits-1)
      if(!Number.isFinite(x)) throw Error('Invalid sample')
      peak=Math.max(peak,Math.abs(x))
      if(Math.abs(x)>=.9999) clipped++
      sum+=x*x
    }
    power+=sum
    levels.push(10*Math.log10(1e-12+sum/((stop-i)*channels)))
  }
  const events=[]
  const gate=Math.max(-65,Math.max(...levels)-40)
  for(let i=1;i<levels.length;i++){
    const db=levels[i]-levels.slice(Math.max(0,i-4),i).reduce((a,b)=>a+b)/Math.min(i,4)
    const ms=Math.round((first+i*hop)*1000/hz)
    if(levels[i]>gate&&db>=riseDb&&ms-(events.at(-1)?.ms??-Infinity)>=minGapMs)
      events.push({ms,riseDb:Math.round(db)})
  }
  let audio
  if(includeAudio){
    const size=(end-first)*channels*2
    if(size>2205000) throw Error('Clip too large. Use a shorter durationMs')
    const out=Buffer.alloc(44+size)
    out.write('RIFF');out.writeUInt32LE(size+36,4);out.write('WAVEfmt ',8)
    out.writeUInt32LE(16,16);out.writeUInt16LE(1,20);out.writeUInt16LE(channels,22)
    out.writeUInt32LE(hz,24);out.writeUInt32LE(hz*channels*2,28)
    out.writeUInt16LE(channels*2,32);out.writeUInt16LE(16,34)
    out.write('data',36);out.writeUInt32LE(size,40)
    for(let i=44,j=offset+first*stride;i<out.length;i+=2,j+=bits/8){
      const x=type===3?data.readFloatLE(j):data.readIntLE(j,bits/8)/2**(bits-1)
      out.writeInt16LE(Math.max(-32768,Math.min(32767,Math.round(x*32768))),i)
    }
    audio=out.toString('base64')
  }
  return {...(audio?{audio}:{}),sampleRate:hz,channels,bits,totalMs:Math.round(frames*1000/hz),startMs,endMs:Math.round(end*1000/hz),
    rmsDbFS:power?Number((10*Math.log10(power/((end-first)*channels))).toFixed(2)):null,
    peakDbFS:peak?Number((20*Math.log10(peak)).toFixed(2)):null,nearClipSamples:clipped,
    candidateCount:events.length,candidates:events.slice(0,160),resolutionMs:10,
    note:'Energy rises only. Window start is not counted. Verify against audio; these are not inferred notes or beats.'}
}
